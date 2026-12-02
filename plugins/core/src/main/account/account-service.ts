import type { AccountState, DeviceSignInState, KiloProfile } from "../../contracts";
import type { ManagedAccountStatus, ManagedReconnectProjection } from "./managed-errors";
import {
	ManagedAccountMismatch,
	ManagedAttemptEnded,
	ManagedRateLimited,
	ManagedSignInInProgress,
	ManagedSignOutFailed,
	SIGN_OUT_RETRY_MESSAGE,
} from "./managed-errors";

/** The Kilo server answered a request with 401. */
export class KiloUnauthorizedError extends Error {}

/** The Kilo CLI's account API, reached through the running server. */
export interface KiloAccountClient {
	/**
	 * Whether credentials are stored, and whether they are a device sign-in
	 * (OAuth); says nothing about whether Kilo still accepts them.
	 */
	authStatus(): Promise<{
		readonly authenticated: boolean;
		readonly oauth?: boolean | undefined;
		/** The CLI sent a managed status field (even if its shape was not trusted). */
		readonly managedWire?: boolean | undefined;
		readonly managed?: ManagedAccountStatus | undefined;
		/** The CLI's existing Kilo auth entry is present; presence only, never its values. */
		readonly legacyAccount?: boolean | undefined;
	}>;
	/**
	 * Rejects with `KiloUnauthorizedError` when the server answers 401: for a
	 * sign-in, that Kilo refuses it; for credentials that are not a sign-in, always.
	 */
	profile(): Promise<KiloProfile>;
	/** Starts device sign-in; the server opens the browser itself. */
	authorize(options?: { readonly reconnect?: boolean }): Promise<{
		readonly url: string;
		readonly instructions?: string | undefined;
		/** Present only for a managed (UTS) attempt the server can cancel by id. */
		readonly attemptID?: string | undefined;
	}>;
	/** Waits for browser approval, or replays the outcome of the named managed attempt. */
	callback(
		signal: AbortSignal,
		attemptID?: string,
	): Promise<ManagedReconnectProjection | undefined>;
	/** Confirms the held managed attempt the person chose. */
	confirm(attemptID: string): Promise<ManagedReconnectProjection>;
	/** Cancels a managed attempt on the server; a legacy attempt has no id. */
	cancel(attemptID: string): Promise<void>;
	signOut(): Promise<void>;
	setOrganization(organizationId: string | null): Promise<void>;
	/** Reloads the CLI's instance so it picks up new credentials. */
	dispose(): Promise<void>;
}

export const DEVICE_CODE_LIFETIME_SECONDS = 900;
const IDLE: DeviceSignInState = { status: "idle" };
type ConfirmationOutcome = "confirmed" | "cancelled";
const EXPIRED_LEGACY_ACCOUNT = {
	signedIn: false,
	profile: null,
	profileError: null,
	signInExpired: true,
} as const;

export const INITIAL_ACCOUNT: AccountState = {
	connection: "pending",
	signedIn: null,
	profile: null,
	profileError: null,
	signInExpired: false,
	deviceSignIn: IDLE,
	organizationError: null,
	refreshing: false,
	switchingOrganization: false,
	signOutError: null,
	managed: null,
	managedWire: false,
	legacyAccount: false,
};

/** The user-enterable code in the CLI's device sign-in instructions. */
function parseDeviceCode(instructions: string | undefined): string | undefined {
	return instructions?.match(/code:\s*(\S+)/i)?.[1];
}

/**
 * The code the user confirms in the browser. The verification URL carries it
 * as its `code` parameter; the instructions text carries the poll secret, which
 * redeems the token rather than matching anything the browser shows, so it is
 * only a fallback for a server that sends a plain URL.
 */
export function deviceUserCode(attempt: {
	readonly url: string;
	readonly instructions?: string | undefined;
}): string | undefined {
	try {
		const code = new URL(attempt.url).searchParams.get("code");
		if (code) return code;
	} catch {
		// Not a URL; fall back to the instructions.
	}
	return parseDeviceCode(attempt.instructions);
}

export function errorMessage(error: unknown, fallback: string): string {
	if (error instanceof Error && error.message) return error.message;
	if (typeof error === "string" && error) return error;
	return fallback;
}

export interface AccountServiceOptions {
	readonly client: () => KiloAccountClient | undefined;
	readonly onChange: (state: AccountState) => void;
	readonly onSignedIn: () => void;
	readonly onSignedOut: () => void;
	readonly focusApp: () => void;
}

/**
 * The signed-in Kilo account, read from the CLI through the server. One
 * service in main so every window and plugin sees the same account and one
 * sign-in flow. Each flow gets an attempt number: cancelling, signing out or
 * losing the server bumps it, so a late approval from an abandoned flow never
 * lands. Signing out always ends signed out — the CLI may already have
 * dropped the credentials (a 401), which is the same outcome. A failed
 * organisation switch stays in `organizationError` until the next switch (or
 * until the server goes away). Once disposed it never publishes again: reads
 * still in flight finish into nothing, because their owner has deactivated.
 *
 * On the legacy wire, only a 401 for a device sign-in means Kilo refuses the
 * credentials. An expired sign-in is shown as signed out, without removing the
 * credential shared with the CLI and VS Code. Other failures can be retried.
 * On the managed wire, auth status is the authority: OAuth also labels an
 * active managed account, and a profile or chat refusal must not expire it.
 * The initial managed callback can be replayed for the same attempt. When
 * neither replay nor release is acknowledged, the attempt stays cancellable.
 */
export class AccountService {
	readonly #options: AccountServiceOptions;
	#state: AccountState = INITIAL_ACCOUNT;
	#disposed = false;
	#attempt = 0;
	#reads = 0;
	#abort: AbortController | undefined;
	/** The server-side attempt a managed authorize returned, so cancel can end it there. */
	#attemptID: string | undefined;
	#cancelRequest: Promise<void> | undefined;
	/** A held managed attempt waiting for the person to confirm the account. */
	#confirmation:
		| {
				readonly attemptID: string;
				readonly signal: AbortSignal;
				readonly complete: (outcome: ConfirmationOutcome) => void;
				readonly fail: (error: ManagedAccountMismatch | ManagedAttemptEnded) => void;
				inFlight: boolean;
		  }
		| undefined;
	#signingIn: Promise<{ signedIn: boolean }> | undefined;
	#legacyOAuth = false;

	constructor(options: AccountServiceOptions) {
		this.#options = options;
	}

	get state(): AccountState {
		return this.#state;
	}

	/** Follows the server: read the account once it is ready. */
	setConnection(connection: AccountState["connection"]): void {
		if (this.#disposed || connection === this.#state.connection) return;
		if (connection !== "connected") {
			this.#abandonSignIn();
			// A read already in flight must not publish an account after the server went away.
			this.#reads += 1;
			this.#legacyOAuth = false;
		}
		this.#set({
			connection,
			...(connection === "connected"
				? {}
				: { organizationError: null, managed: null, managedWire: false, legacyAccount: false }),
		});
		if (connection === "connected") void this.refresh();
	}

	async refresh(): Promise<void> {
		const client = this.#options.client();
		if (!client || this.#state.connection !== "connected") return;
		this.#set({ refreshing: true });
		try {
			await this.#read(client);
		} finally {
			this.#set({ refreshing: false });
		}
	}

	/**
	 * A request Kilo made for this sign-in was refused because Kilo no longer
	 * accepts it. Signing in again replaces the sign-in (and reloads the server).
	 */
	signInRefused(): void {
		if (this.#state.signedIn !== true || !this.#legacyOAuth || this.#signingIn) return;
		this.#set(EXPIRED_LEGACY_ACCOUNT);
	}

	signIn(): Promise<{ signedIn: boolean }> {
		return this.#startSignIn(false);
	}

	/**
	 * Starts the explicit managed reconnect only for an eligible existing
	 * account: a present legacy auth entry while the managed account is signed
	 * out or failed. Active UTS, a mismatch, or a CLI without the field stays
	 * on ordinary sign-in.
	 */
	reconnect(): Promise<{ signedIn: boolean }> {
		const state = this.#state.managed?.state;
		const failed =
			state === "failed" &&
			this.#state.managed?.reason !== "account_mismatch" &&
			this.#state.managed?.reason !== "sign_in_in_progress";
		if (!this.#state.legacyAccount || !(state === "signed_out" || failed)) {
			return Promise.resolve({ signedIn: false });
		}
		return this.#startSignIn(true);
	}

	#startSignIn(reconnect: boolean): Promise<{ signedIn: boolean }> {
		if (this.#signingIn) return this.#signingIn;
		if (this.#attemptID !== undefined) return Promise.resolve({ signedIn: false });
		const generation = this.#attempt;
		const owned = Promise.resolve()
			.then(() => {
				if (generation !== this.#attempt) return { signedIn: false };
				return this.#runSignIn(reconnect);
			})
			.finally(() => {
				if (this.#signingIn === owned) this.#signingIn = undefined;
			});
		this.#signingIn = owned;
		return owned;
	}

	/**
	 * Confirms the exact held managed attempt the caller names. A stale window's
	 * attempt id never matches, so it cannot confirm a newer attempt.
	 */
	async confirmSignIn(attemptID: string): Promise<void> {
		const pending = this.#confirmation;
		const client = this.#options.client();
		if (!pending || pending.attemptID !== attemptID || pending.inFlight || !client) return;
		pending.inFlight = true;
		try {
			const confirmed = await client.confirm(attemptID);
			if (confirmed.confirmationRequired) throw new Error("Kilo did not confirm the sign-in.");
			if (this.#confirmation === pending) pending.complete("confirmed");
		} catch (error) {
			if (this.#confirmation !== pending) return;
			if (error instanceof ManagedAccountMismatch) {
				pending.fail(error);
				return;
			}
			// A lost response may hide a commit. Only this attempt's callback can prove it published.
			const signal = AbortSignal.any([pending.signal, AbortSignal.timeout(10_000)]);
			try {
				const replay = await client.callback(signal, attemptID);
				if (this.#confirmation !== pending) return;
				if (replay?.confirmationRequired === false) {
					pending.complete("confirmed");
					return;
				}
			} catch (replayError) {
				if (this.#confirmation !== pending) return;
				if (
					replayError instanceof ManagedAttemptEnded ||
					replayError instanceof ManagedAccountMismatch
				) {
					pending.fail(replayError);
					return;
				}
			}
			// Keep the exact attempt available for Retry and Cancel.
			pending.inFlight = false;
			this.#set({
				deviceSignIn: {
					...this.#state.deviceSignIn,
					error: errorMessage(error, "Could not confirm the account"),
				},
			});
		}
	}

	async cancelSignIn(): Promise<void> {
		const attemptID = this.#attemptID;
		const client = this.#options.client();
		const reconnect = this.#state.deviceSignIn.reconnect;
		this.#abandonSignIn(attemptID);
		if (attemptID === undefined) return;
		const attempt = this.#attempt;
		this.#set({ deviceSignIn: { status: "initiating", ...(reconnect ? { reconnect } : {}) } });
		if (attempt !== this.#attempt) return;
		try {
			if (!client) throw new Error("Kilo is unavailable.");
			await this.#cancelAttempt(client, attemptID);
		} catch {
			if (attempt !== this.#attempt) return;
			this.#set({
				deviceSignIn: {
					status: "error",
					attemptID,
					error: "Could not cancel the sign-in. Try Cancel again.",
					...(reconnect ? { reconnect } : {}),
				},
			});
			return;
		}
		if (attempt !== this.#attempt) return;
		this.#attemptID = undefined;
		this.#set({ deviceSignIn: IDLE });
	}

	#cancelAttempt(client: KiloAccountClient, attemptID: string): Promise<void> {
		if (this.#cancelRequest) return this.#cancelRequest;
		const request = client.cancel(attemptID).finally(() => {
			if (this.#cancelRequest === request) this.#cancelRequest = undefined;
		});
		this.#cancelRequest = request;
		return request;
	}

	/** Ends any sign-in and stops publishing state. */
	dispose(): void {
		this.#disposed = true;
		this.cancelSignIn();
	}

	async signOut(): Promise<void> {
		const client = this.#options.client();
		if (!client) return;
		this.#abandonSignIn();
		// Invalidate any read that started before this sign-out.
		this.#reads += 1;
		try {
			await client.signOut();
		} catch (error) {
			if (error instanceof ManagedSignOutFailed) {
				// A durable revocation fence can already report authenticated:false, so a read here
				// would publish signed-out. Keep the last state and let the retry notice lead.
				this.#reads += 1;
				this.#set({ signOutError: SIGN_OUT_RETRY_MESSAGE });
				return;
			}
			// Legacy sign-out errors keep the old outcome: the next read is the authority.
		}
		this.#options.onSignedOut();
		await client.dispose().catch(() => undefined);
		// Drop any read that overlapped the sign-out before publishing the confirmed outcome.
		this.#reads += 1;
		this.#legacyOAuth = false;
		this.#set({
			signedIn: false,
			profile: null,
			profileError: null,
			signInExpired: false,
			organizationError: null,
			signOutError: null,
		});
		await this.#read(client);
	}

	async setOrganization(organizationId: string | null): Promise<void> {
		const client = this.#options.client();
		if (!client) return;
		this.#set({ switchingOrganization: true, organizationError: null });
		try {
			await client.setOrganization(organizationId);
			await client.dispose().catch(() => undefined);
		} catch (error) {
			this.#set({
				organizationError: {
					message: errorMessage(error, "Could not switch organization"),
					organizationId,
				},
			});
		} finally {
			await this.#read(client).catch(() => undefined);
			this.#set({ switchingOrganization: false });
		}
	}

	async #runSignIn(reconnect: boolean): Promise<{ signedIn: boolean }> {
		const client = this.#options.client();
		if (!client || this.#state.connection !== "connected") return { signedIn: false };
		const attempt = ++this.#attempt;
		const abort = new AbortController();
		this.#abort = abort;
		this.#attemptID = undefined;
		const current = () => attempt === this.#attempt;
		let unresolvedAttemptID: string | undefined;
		this.#set({ deviceSignIn: { status: "initiating" } });
		try {
			const { url, instructions, attemptID } = await client.authorize(
				reconnect ? { reconnect: true } : undefined,
			);
			if (!current()) {
				// Cancel while authorize was in flight: drop the late response without showing it,
				// and end the exact server attempt it names.
				if (attemptID !== undefined) void client.cancel(attemptID).catch(() => undefined);
				return { signedIn: false };
			}
			this.#attemptID = attemptID;
			if (reconnect && attemptID === undefined) {
				throw new Error("Kilo did not name the reconnect attempt.");
			}
			const code = deviceUserCode({ url, instructions });
			this.#set({
				deviceSignIn: {
					status: "waiting",
					...(code !== undefined ? { code } : {}),
					verificationUrl: url,
					expiresIn: DEVICE_CODE_LIFETIME_SECONDS,
					...(reconnect ? { reconnect: true } : {}),
				},
			});
			let projection: ManagedReconnectProjection | undefined;
			try {
				projection = await client.callback(abort.signal, attemptID);
			} catch (error) {
				if (
					!current() ||
					attemptID === undefined ||
					error instanceof ManagedAttemptEnded ||
					error instanceof ManagedAccountMismatch
				) {
					throw error;
				}
				try {
					const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(10_000)]);
					projection = await client.callback(signal, attemptID);
				} catch (replayError) {
					if (
						!current() ||
						replayError instanceof ManagedAttemptEnded ||
						replayError instanceof ManagedAccountMismatch
					) {
						throw replayError;
					}
					try {
						await this.#cancelAttempt(client, attemptID);
					} catch {
						unresolvedAttemptID = attemptID;
					}
					throw error;
				}
			}
			if (!current()) return { signedIn: false };
			if (projection?.confirmationRequired) {
				if (attemptID === undefined) {
					throw new Error("Kilo did not name the sign-in to confirm.");
				}
				const outcome = await new Promise<ConfirmationOutcome>((complete, fail) => {
					this.#confirmation = {
						attemptID,
						signal: abort.signal,
						complete,
						fail,
						inFlight: false,
					};
					this.#set({
						deviceSignIn: {
							status: "confirming",
							account: projection.account,
							attemptID,
							...(reconnect ? { reconnect: true } : {}),
						},
					});
				});
				if (!current() || outcome === "cancelled") return { signedIn: false };
				this.#confirmation = undefined;
			}
			// Approval happens in the browser; bring the person back to see it finish.
			this.#options.focusApp();
			this.#set({ deviceSignIn: { status: "finishing" } });
			await client.dispose().catch(() => undefined);
			if (!current()) return { signedIn: false };
			await this.#read(client);
			if (!current()) return { signedIn: false };
			this.#set({ deviceSignIn: IDLE });
			this.#set({ signOutError: null });
			if (this.#state.signedIn) this.#options.onSignedIn();
			return { signedIn: this.#state.signedIn === true };
		} catch (error) {
			if (current()) {
				if (error instanceof ManagedSignInInProgress) {
					this.#set({
						deviceSignIn: IDLE,
						managed: { state: "failed", reason: "sign_in_in_progress" },
						managedWire: true,
						signInExpired: false,
					});
					await this.#read(client);
					return { signedIn: false };
				}
				if (error instanceof ManagedAttemptEnded) {
					this.#confirmation = undefined;
					this.#attemptID = undefined;
				}
				const mismatch = error instanceof ManagedAccountMismatch;
				if (unresolvedAttemptID !== undefined) {
					this.#set({
						deviceSignIn: {
							status: "error",
							attemptID: unresolvedAttemptID,
							error: "Could not recover the sign-in. Cancel this attempt to start again.",
							...(reconnect ? { reconnect: true } : {}),
						},
					});
					return { signedIn: false };
				}
				this.#set({
					deviceSignIn: {
						status: "error",
						error:
							error instanceof ManagedRateLimited
								? error.userMessage
								: errorMessage(error, "Sign-in failed"),
						...(reconnect ? { reconnect: true } : {}),
					},
					...(mismatch ? { managed: { state: "failed", reason: "account_mismatch" } } : {}),
				});
				// Publish the CLI's settled managed state without clearing the
				// failure the person just saw. A typed mismatch is already settled
				// above, so a failed follow-up read cannot erase it.
				await this.#read(client);
			}
			return { signedIn: false };
		} finally {
			if (current()) {
				this.#confirmation = undefined;
				this.#attemptID = unresolvedAttemptID;
				this.#abort = undefined;
			}
		}
	}

	#abandonSignIn(attemptID?: string): void {
		this.#attempt += 1;
		if (this.#signingIn) this.#reads += 1;
		this.#signingIn = undefined;
		this.#attemptID = attemptID;
		if (attemptID === undefined) this.#cancelRequest = undefined;
		this.#confirmation?.complete("cancelled");
		this.#confirmation = undefined;
		this.#abort?.abort();
		this.#abort = undefined;
		if (attemptID === undefined && this.#state.deviceSignIn.status !== "idle") {
			this.#set({ deviceSignIn: IDLE });
		}
	}

	async #read(client: KiloAccountClient): Promise<void> {
		const read = ++this.#reads;
		let status: Awaited<ReturnType<KiloAccountClient["authStatus"]>>;
		try {
			status = await client.authStatus();
		} catch {
			if (read !== this.#reads) return;
			this.#legacyOAuth = false;
			// Unknown read errors keep any existing retry notice instead of clearing it.
			this.#set({ signedIn: false, profile: null, profileError: null });
			return;
		}
		if (read !== this.#reads) return;
		const managed = status.managed ?? null;
		const managedWire = status.managedWire === true;
		const legacyAccount = status.legacyAccount === true;
		this.#legacyOAuth = status.authenticated && status.oauth === true && !managedWire && !managed;
		const pending = managed?.state === "failed" && managed.reason === "revocation_pending";
		// Clear the retry notice only on a confirmed outcome; a durable fence survives restarts.
		const signOutError = pending
			? SIGN_OUT_RETRY_MESSAGE
			: status.authenticated || !managedWire || managed?.state === "signed_out"
				? null
				: (this.#state.signOutError ?? null);
		const accountStatus = { managed, managedWire, legacyAccount, signOutError };
		if (!status.authenticated) {
			this.#set({
				...accountStatus,
				signedIn: false,
				profile: null,
				profileError: null,
				signInExpired: false,
			});
			return;
		}
		let profile: KiloProfile;
		try {
			profile = await client.profile();
		} catch (error) {
			if (read !== this.#reads) return;
			const phase = this.#state.deviceSignIn.status;
			if (
				error instanceof KiloUnauthorizedError &&
				this.#legacyOAuth &&
				phase !== "initiating" &&
				phase !== "waiting" &&
				phase !== "confirming"
			) {
				this.#set({ ...accountStatus, ...EXPIRED_LEGACY_ACCOUNT });
				return;
			}
			this.#set({
				...accountStatus,
				signedIn: true,
				profile: null,
				profileError: errorMessage(error, "Could not load your Kilo account"),
				signInExpired: false,
			});
			return;
		}
		if (read !== this.#reads) return;
		this.#set({
			...accountStatus,
			signedIn: true,
			profile,
			profileError: null,
			signInExpired: false,
		});
	}

	#set(patch: Partial<AccountState>): void {
		if (this.#disposed) return;
		this.#state = { ...this.#state, ...patch };
		this.#options.onChange(this.#state);
	}
}
