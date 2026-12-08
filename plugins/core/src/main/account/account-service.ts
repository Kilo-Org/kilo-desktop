import type { AccountState, DeviceSignInState, KiloProfile } from "../../contracts";
import type { ManagedAccountStatus, ManagedReconnectProjection } from "./managed-errors";
import {
	ManagedAccountMismatch,
	ManagedAttemptEnded,
	ManagedRateLimited,
	ManagedReconnectRequired,
	ManagedSignOutFailed,
	SIGN_OUT_RETRY_MESSAGE,
} from "./managed-errors";

/** The Kilo server answered a request with 401. */
export class KiloUnauthorizedError extends Error {}

/** The account status the CLI's managed (UTS) wire reports. */
export interface ManagedAuthStatus {
	readonly managed: ManagedAccountStatus;
	/** The CLI's existing pre-UTS Kilo auth entry is present; presence only. */
	readonly legacyAccount: boolean;
}

/** The Kilo CLI's account API, reached through the running server. */
export interface KiloAccountClient {
	/** The account status the CLI's managed (UTS) wire reports. */
	authStatus(): Promise<ManagedAuthStatus>;
	/**
	 * Rejects with `KiloUnauthorizedError` when the server answers 401: Kilo
	 * refuses the stored sign-in.
	 */
	profile(): Promise<KiloProfile>;
	/** Starts device sign-in; the server opens the browser itself. */
	authorize(options?: { readonly reconnect?: boolean }): Promise<{
		readonly url: string;
		readonly instructions?: string | undefined;
		/** The managed attempt the server can cancel and complete by id. */
		readonly attemptID: string;
		/** The CLI's deadline for the device code, as Unix milliseconds. */
		readonly expiresAt?: number | undefined;
	}>;
	/** Resolves once the person approves in the browser. */
	callback(signal: AbortSignal, attemptID: string): Promise<ManagedReconnectProjection | undefined>;
	/** Confirms the held managed attempt the person chose. */
	confirm(attemptID: string): Promise<ManagedReconnectProjection>;
	/** Cancels the managed attempt on the server. */
	cancel(attemptID: string): Promise<void>;
	signOut(): Promise<void>;
	/** Reloads the CLI's instance so it picks up new credentials. */
	dispose(): Promise<void>;
}

const IDLE: DeviceSignInState = { status: "idle" };
type ConfirmationOutcome = "confirmed" | "cancelled";
/**
 * What one account read proved: a still signed-out CLI, a signed-in one, or a
 * reply that cannot justify starting or attributing a sign-in (a transport
 * error, `pending`, an inactive or revocation-pending grant, or a stale read).
 */
type ReadOutcome =
	| { readonly kind: "signed_out"; readonly legacyAccount: boolean }
	| { readonly kind: "signed_in" }
	| { readonly kind: "other" };
interface HeldConfirmation {
	readonly attemptID: string;
	readonly resolve: (outcome: ConfirmationOutcome) => void;
}

export const INITIAL_ACCOUNT: AccountState = {
	connection: "pending",
	signedIn: null,
	profile: null,
	profileError: null,
	signInExpired: false,
	deviceSignIn: IDLE,
	refreshing: false,
	signOutError: null,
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
	/** Opens the CLI's verification URL in the host browser. */
	readonly openUrl: (url: string) => void;
}

/**
 * The signed-in Kilo account, read from the CLI through the server. One
 * service in main so every window and plugin sees the same account and one
 * sign-in flow. Each flow gets an attempt number: cancelling, signing out or
 * losing the server bumps it, so a late approval from an abandoned flow never
 * lands. Signing out always ends signed out — the CLI may already have
 * dropped the credentials (a 401), which is the same outcome. Once disposed
 * it never publishes again: reads still in flight finish into nothing,
 * because their owner has deactivated.
 *
 * `authStatus` reports the CLI's managed account state, so a failed profile
 * read that Kilo answers with 401 means Kilo refuses the sign-in. The account
 * then reads signed out with `signInExpired`, which any read that finds it
 * signed in, a sign-out or the credentials disappearing clears; the
 * credentials are kept, as the Kilo CLI and VS Code keep them. Any other
 * failure stays a `profileError` the person can retry. Mid-session the profile
 * is not read again, so a chat request Kilo refuses for the same reason
 * (`signInRefused`) marks the sign-in expired the same way.
 *
 * An existing pre-UTS Kilo sign-in (`legacyAccount`) cannot start an ordinary
 * managed enrollment: the CLI asks for the explicit reconnect, whose verified
 * account may still need the person's confirmation before it is attached.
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
	/** A held managed reconnect waiting for the person to confirm the account. */
	#confirmation: HeldConfirmation | undefined;
	#signingIn: Promise<{ signedIn: boolean }> | undefined;
	/** The CLI reports the managed grant itself inactive; only a sign-out recovers it. */
	#inactive = false;
	/**
	 * An abandoned attempt's reply went missing, so only a fresh account read can
	 * prove the CLI's state before another authorize starts. Cleared once a read
	 * proves a signed-in or plain signed-out CLI.
	 */
	#needsReconcile = false;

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
			this.#needsReconcile = false;
			// A read already in flight must not publish an account after the server went away.
			this.#reads += 1;
		}
		this.#set({
			connection,
			...(connection === "connected" ? {} : { legacyAccount: false }),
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
		if (this.#state.signedIn !== true || this.#signInInProgress()) return;
		this.#markExpired();
	}

	signIn(): Promise<{ signedIn: boolean }> {
		// An unfinished sign-out must finish first, and an inactive grant is cleared
		// the same way; neither may start an ordinary or a reconnect enrollment.
		if (this.#enrollmentBlocked()) return Promise.resolve({ signedIn: false });
		if (this.#state.legacyAccount) return this.reconnect();
		return this.#startSignIn(false);
	}

	/** Reconnects an existing pre-UTS Kilo sign-in through the managed reconnect. */
	reconnect(): Promise<{ signedIn: boolean }> {
		if (
			this.#enrollmentBlocked() ||
			!this.#state.legacyAccount ||
			this.#state.signedIn === true
		) {
			return Promise.resolve({ signedIn: false });
		}
		return this.#startSignIn(true);
	}

	/** No enrollment may start while the grant is inactive or a sign-out is unfinished. */
	#enrollmentBlocked(): boolean {
		return this.#inactive || this.#state.signOutError !== null;
	}

	#startSignIn(reconnect: boolean): Promise<{ signedIn: boolean }> {
		this.#signingIn ??= this.#beginSignIn(reconnect).finally(() => {
			this.#signingIn = undefined;
		});
		return this.#signingIn;
	}

	async #beginSignIn(reconnect: boolean): Promise<{ signedIn: boolean }> {
		const stale = this.#attemptID;
		if (stale === undefined && !this.#needsReconcile) return this.#runSignIn(reconnect);
		const generation = this.#attempt;
		const client = this.#options.client();
		if (stale !== undefined) {
			try {
				await client?.cancel(stale);
			} catch (error) {
				if (this.#attempt === generation) {
					// The CLI still holds this attempt; keep it cancellable.
					this.#attemptID = stale;
					this.#set({
						deviceSignIn: {
							status: "error",
							attemptID: stale,
							error: errorMessage(error, "Could not cancel the previous sign-in."),
							...(this.#state.deviceSignIn.reconnect ? { reconnect: true } : {}),
						},
					});
				}
				return { signedIn: false };
			}
			// A concurrent Cancel advanced the flow while the cancel was in flight.
			if (this.#attempt !== generation) return { signedIn: false };
			this.#attemptID = undefined;
		}
		this.#set({ deviceSignIn: IDLE });
		// The lost reply may have hidden a committed sign-in. Stay on this path
		// until a read proves the CLI's state, so no retry authorizes blindly.
		this.#needsReconcile = true;
		if (!client) return { signedIn: false };
		const observed = await this.#read(client);
		if (this.#attempt !== generation) return { signedIn: false };
		// An unrelated host or CLI may have signed in; without attempt-scoped
		// proof this flow cannot attribute that sign-in to the app.
		if (observed.kind === "signed_in") return { signedIn: true };
		if (observed.kind === "signed_out") {
			if (this.#enrollmentBlocked()) return { signedIn: false };
			// The fresh read owns the pre-UTS marker: start the reconnect it names.
			return this.#runSignIn(observed.legacyAccount);
		}
		// An unreadable reply, a pending attempt, or a grant that needs a
		// sign-out first cannot justify starting another authorize.
		if (!this.#enrollmentBlocked()) {
			this.#set({
				deviceSignIn: {
					status: "error",
					error: "Could not verify the account status. Try again.",
				},
			});
		}
		return { signedIn: false };
	}

	/**
	 * Confirms the exact held managed attempt the caller names. A stale window's
	 * attempt id never matches, so it cannot confirm a newer attempt.
	 */
	async confirmSignIn(attemptID: string): Promise<void> {
		const pending = this.#confirmation;
		const client = this.#options.client();
		if (!pending || pending.attemptID !== attemptID || !client) return;
		if (this.#state.deviceSignIn.busy === true) return;
		const reconnect = this.#state.deviceSignIn.reconnect === true;
		const current = this.#state.deviceSignIn;
		this.#set({
			deviceSignIn: {
				status: "confirming",
				...(current.attemptID === undefined ? {} : { attemptID: current.attemptID }),
				...(current.account === undefined ? {} : { account: current.account }),
				...(reconnect ? { reconnect: true } : {}),
				busy: true,
			},
		});
		try {
			const confirmed = await client.confirm(attemptID);
			if (confirmed.confirmationRequired) throw new Error("Kilo did not confirm the sign-in.");
			if (this.#confirmation === pending) pending.resolve("confirmed");
		} catch (error) {
			if (this.#confirmation !== pending) return;
			if (error instanceof ManagedAttemptEnded || error instanceof ManagedAccountMismatch) {
				this.#settleEnded(pending, error, reconnect);
				return;
			}
			// A lost or ambiguous reply may hide a committed account. Replay this
			// attempt's callback, then ask auth status, before showing Confirm again.
			const reconciled = await this.#reconcileConfirmed(client, attemptID);
			if (this.#confirmation !== pending) return;
			if (reconciled.outcome === "confirmed") {
				pending.resolve("confirmed");
				return;
			}
			if (reconciled.outcome === "ended") {
				this.#settleEnded(pending, reconciled.error, reconnect);
				return;
			}
			this.#set({
				deviceSignIn: {
					...this.#state.deviceSignIn,
					busy: false,
					error: errorMessage(error, "Could not confirm the account"),
				},
			});
		}
	}

	/** The attempt is dead: leave confirmation, settle the flow, offer a fresh reconnect. */
	#settleEnded(pending: HeldConfirmation, error: Error, reconnect: boolean): void {
		this.#confirmation = undefined;
		this.#attemptID = undefined;
		this.#set({
			deviceSignIn: {
				status: "error",
				error: errorMessage(error, "This sign-in attempt has ended."),
				...(reconnect ? { reconnect: true } : {}),
			},
		});
		pending.resolve("cancelled");
	}

	/**
	 * A confirm reply went missing. Only the attempt's own callback can prove this
	 * exact attempt committed: a validated settled projection for `attemptID`.
	 * A generic `signed_in` auth status could belong to another attempt or host.
	 */
	async #reconcileConfirmed(
		client: KiloAccountClient,
		attemptID: string,
	): Promise<
		| { readonly outcome: "confirmed" }
		| { readonly outcome: "ended"; readonly error: ManagedAttemptEnded | ManagedAccountMismatch }
		| { readonly outcome: "unknown" }
	> {
		try {
			const replay = await client.callback(AbortSignal.timeout(10_000), attemptID);
			// `undefined` is an unreadable or ordinary completion, not this attempt's proof.
			if (replay !== undefined && replay.confirmationRequired === false) {
				return { outcome: "confirmed" };
			}
		} catch (error) {
			if (error instanceof ManagedAttemptEnded || error instanceof ManagedAccountMismatch) {
				return { outcome: "ended", error };
			}
		}
		return { outcome: "unknown" };
	}

	cancelSignIn(): void {
		const pending = this.#confirmation;
		const client = this.#options.client();
		if (pending) {
			// A confirm reply may already have committed; never discard it mid-flight.
			if (this.#state.deviceSignIn.busy === true) return;
			const reconnect = this.#state.deviceSignIn.reconnect === true;
			const current = this.#state.deviceSignIn;
			this.#set({
				deviceSignIn: {
					status: "confirming",
					...(current.attemptID === undefined ? {} : { attemptID: current.attemptID }),
					...(current.account === undefined ? {} : { account: current.account }),
					...(reconnect ? { reconnect: true } : {}),
					busy: true,
				},
			});
			const finish = () => {
				if (this.#confirmation !== pending) return;
				this.#confirmation = undefined;
				this.#attemptID = undefined;
				// The cancelled attempt may have committed; the read below decides.
				this.#needsReconcile = true;
				this.#set({ deviceSignIn: IDLE });
				pending.resolve("cancelled");
				// Report the CLI's actual state, but do not attribute this cancelled
				// attempt to a sign-in it cannot prove.
				if (client) void this.#read(client);
			};
			if (!client) {
				finish();
				return;
			}
			// Keep the attempt and the confirmation until the CLI confirms the cancel.
			void client.cancel(pending.attemptID).then(finish, (error: unknown) => {
				if (this.#confirmation !== pending) return;
				this.#attemptID = pending.attemptID;
				this.#set({
					deviceSignIn: {
						...this.#state.deviceSignIn,
						busy: false,
						error: errorMessage(error, "Could not cancel the sign-in."),
					},
				});
			});
			return;
		}
		const attemptID = this.#attemptID;
		if (attemptID === undefined) {
			this.#abandonSignIn();
			return;
		}
		const reconnect = this.#state.deviceSignIn.reconnect === true;
		this.#abandonSignIn();
		const generation = this.#attempt;
		if (!client) {
			this.#attemptID = undefined;
			this.#set({ deviceSignIn: IDLE });
			return;
		}
		this.#set({ deviceSignIn: IDLE });
		// The attempt id stays set until the CLI confirms the cancel.
		void client.cancel(attemptID).then(
			() => {
				if (generation !== this.#attempt) return;
				this.#attemptID = undefined;
				// The attempt may have committed before its reply was lost.
				this.#needsReconcile = true;
				this.#set({ deviceSignIn: IDLE });
				void this.#read(client);
			},
			(error: unknown) => {
				if (generation !== this.#attempt) return;
				this.#attemptID = attemptID;
				this.#set({
					deviceSignIn: {
						status: "error",
						attemptID,
						error: errorMessage(error, "Could not cancel the sign-in."),
						...(reconnect ? { reconnect: true } : {}),
					},
				});
			},
		);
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
		this.#needsReconcile = false;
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
			// Any other sign-out failure: the next read is the authority.
		}
		this.#options.onSignedOut();
		await client.dispose().catch(() => undefined);
		// Drop any read that overlapped the sign-out before publishing the confirmed outcome.
		this.#reads += 1;
		this.#set({
			signedIn: false,
			profile: null,
			profileError: null,
			signInExpired: false,
			signOutError: null,
		});
		await this.#read(client);
	}

	async #runSignIn(reconnect: boolean): Promise<{ signedIn: boolean }> {
		const client = this.#options.client();
		if (!client || this.#state.connection !== "connected") return { signedIn: false };
		const attempt = ++this.#attempt;
		const abort = new AbortController();
		this.#abort = abort;
		this.#attemptID = undefined;
		const current = () => attempt === this.#attempt;
		/** An attempt whose callback reply was lost, kept cancellable for Try again. */
		let unresolvedAttemptID: string | undefined;
		this.#set({ deviceSignIn: { status: "initiating" } });
		try {
			const { url, instructions, attemptID, expiresAt } = await client.authorize(
				reconnect ? { reconnect: true } : undefined,
			);
			if (!current()) {
				// Cancel while authorize was in flight: drop the late response without showing it,
				// and end the exact server attempt it names.
				void client.cancel(attemptID).catch(() => undefined);
				return { signedIn: false };
			}
			this.#attemptID = attemptID;
			const code = deviceUserCode({ url, instructions });
			// serve mode has no browser opener of its own; the host opens the exact URL.
			this.#options.openUrl(url);
			this.#set({
				deviceSignIn: {
					status: "waiting",
					...(code !== undefined ? { code } : {}),
					verificationUrl: url,
					...(expiresAt === undefined ? {} : { expiresAt }),
					...(reconnect ? { reconnect: true } : {}),
				},
			});
			const projection = await client.callback(abort.signal, attemptID);
			if (!current()) return { signedIn: false };
			if (projection?.confirmationRequired) {
				this.#set({
					deviceSignIn: {
						status: "confirming",
						account: projection.account,
						attemptID,
						...(reconnect ? { reconnect: true } : {}),
					},
				});
				const outcome = await new Promise<ConfirmationOutcome>((resolve) => {
					this.#confirmation = { attemptID, resolve };
				});
				this.#confirmation = undefined;
				if (!current() || outcome === "cancelled") return { signedIn: false };
			}
			// Approval happens in the browser; bring the person back to see it finish.
			this.#options.focusApp();
			this.#set({ deviceSignIn: { status: "finishing" } });
			await client.dispose().catch(() => undefined);
			await this.#read(client);
			if (!current()) return { signedIn: false };
			this.#set({ deviceSignIn: IDLE });
			this.#set({ signOutError: null });
			if (this.#state.signedIn) this.#options.onSignedIn();
			return { signedIn: this.#state.signedIn === true };
		} catch (error) {
			if (current()) {
				if (error instanceof ManagedReconnectRequired) {
					// The CLI only learns the legacy entry from auth status; publish it so the
					// reconnect action is offered instead of another ordinary sign-in.
					this.#set({ legacyAccount: true, deviceSignIn: IDLE });
					return { signedIn: false };
				}
				// A terminal attempt is dead; any other failure may leave the CLI holding
				// this attempt, so keep its id available to Cancel and for Try again.
				if (
					this.#attemptID !== undefined &&
					!(error instanceof ManagedAttemptEnded) &&
					!(error instanceof ManagedAccountMismatch)
				) {
					unresolvedAttemptID = this.#attemptID;
				}
				this.#set({
					deviceSignIn: {
						status: "error",
						error:
							error instanceof ManagedRateLimited
								? error.userMessage
								: errorMessage(error, "Sign-in failed"),
						...(unresolvedAttemptID === undefined ? {} : { attemptID: unresolvedAttemptID }),
						...(reconnect ? { reconnect: true } : {}),
					},
				});
			}
			return { signedIn: false };
		} finally {
			if (this.#attempt === attempt) {
				this.#confirmation = undefined;
				this.#attemptID = unresolvedAttemptID;
				this.#abort = undefined;
			}
		}
	}

	#abandonSignIn(): void {
		this.#attempt += 1;
		this.#abort?.abort();
		this.#abort = undefined;
		this.#confirmation?.resolve("cancelled");
		this.#confirmation = undefined;
		if (this.#state.deviceSignIn.status !== "idle") this.#set({ deviceSignIn: IDLE });
	}

	async #read(client: KiloAccountClient): Promise<ReadOutcome> {
		const read = ++this.#reads;
		let status: ManagedAuthStatus;
		try {
			status = await client.authStatus();
		} catch {
			if (read !== this.#reads) return { kind: "other" };
			// Unknown read errors keep any existing retry notice instead of clearing it.
			this.#set({ signedIn: false, profile: null, profileError: null });
			return { kind: "other" };
		}
		if (read !== this.#reads) return { kind: "other" };
		const managed = status.managed;
		const legacyAccount = status.legacyAccount;
		const inactive = managed.state === "failed" && managed.reason === "inactive";
		this.#inactive = inactive;
		const pending = managed.state === "failed" && managed.reason === "revocation_pending";
		// Clear the retry notice only on a confirmed outcome; a durable fence survives restarts.
		const signOutError = pending
			? SIGN_OUT_RETRY_MESSAGE
			: managed.state === "signed_in" || managed.state === "signed_out"
				? null
				: (this.#state.signOutError ?? null);
		const accountStatus = { legacyAccount, signOutError };
		if (managed.state !== "signed_in") {
			// No active account. An inactive grant is recoverable only by signing out.
			this.#set({
				...accountStatus,
				signedIn: false,
				profile: null,
				profileError: null,
				signInExpired: inactive,
			});
			// Only a plain signed-out CLI may start or attribute a sign-in; `pending`
			// and every failure (including a revocation fence) cannot.
			if (managed.state === "signed_out") {
				this.#needsReconcile = false;
				return { kind: "signed_out", legacyAccount };
			}
			return { kind: "other" };
		}
		let profile: KiloProfile;
		try {
			profile = await client.profile();
		} catch (error) {
			if (read !== this.#reads) return { kind: "other" };
			// A 401 says Kilo no longer accepts the sign-in; any other failure is passing.
			// Not while a sign-in is storing new credentials, which are about to replace these.
			if (error instanceof KiloUnauthorizedError && !this.#signInInProgress()) {
				this.#markExpired(accountStatus);
				return { kind: "other" };
			}
			this.#set({
				...accountStatus,
				signedIn: true,
				profile: null,
				profileError: errorMessage(error, "Could not load your Kilo account"),
				signInExpired: false,
			});
			this.#needsReconcile = false;
			return { kind: "signed_in" };
		}
		if (read !== this.#reads) return { kind: "other" };
		this.#set({
			...accountStatus,
			signedIn: true,
			profile,
			profileError: null,
			signInExpired: false,
		});
		this.#needsReconcile = false;
		return { kind: "signed_in" };
	}

	#signInInProgress(): boolean {
		const status = this.#state.deviceSignIn.status;
		return status === "initiating" || status === "waiting" || status === "confirming";
	}

	/**
	 * The credentials stay: every Kilo app on the machine shares them, and the
	 * Kilo CLI and VS Code keep them too. Signing in again replaces them.
	 */
	#markExpired(patch: Partial<Pick<AccountState, "signOutError" | "legacyAccount">> = {}): void {
		this.#set({
			signedIn: false,
			profile: null,
			profileError: null,
			signInExpired: true,
			...patch,
		});
	}

	#set(patch: Partial<AccountState>): void {
		if (this.#disposed) return;
		this.#state = { ...this.#state, ...patch };
		this.#options.onChange(this.#state);
	}
}
