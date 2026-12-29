import type {
	AccountState,
	DeviceSignInState,
	KiloProfile,
	OrganizationSwitchState,
} from "../../contracts";
import type { ManagedAccountStatus, ManagedReconnectProjection } from "./managed-errors";
import {
	accountStoreErrorForReason,
	ManagedAccountMismatch,
	ManagedAttemptEnded,
	ManagedAuthorizeFailed,
	ManagedInvalidAuthorizeResponse,
	ManagedInvalidOrganizationStartResponse,
	ManagedOrganizationError,
	ManagedRateLimited,
	ManagedReconnectRequired,
	ManagedSignOutFailed,
	SIGN_OUT_RETRY_MESSAGE,
} from "./managed-errors";

/** Result of starting a managed organization switch on the CLI. */
export type OrganizationStartResult =
	| { readonly status: "completed" }
	| {
			readonly status: "pending";
			readonly kind: "device";
			readonly attemptID: string;
			readonly url: string;
			readonly code: string;
			readonly expiresAt: number;
	  }
	| {
			readonly status: "pending";
			readonly kind: "browser";
			readonly attemptID: string;
			readonly url: string;
	  };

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
	/** Starts managed sign-in (loopback browser OAuth with device fallback). */
	authorize(
		options?: { readonly reconnect?: boolean },
		signal?: AbortSignal,
	): Promise<{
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
	/** Starts switching to an organization (or `null` for Personal) under policy scope. */
	startOrganization(
		organizationId: string | null,
		signal: AbortSignal,
	): Promise<OrganizationStartResult>;
	/** Waits for the pending organization consent attempt to finish. */
	completeOrganization(attemptID: string, signal: AbortSignal): Promise<void>;
	/** Cancels a pending organization switch attempt on the server. */
	cancelOrganization(attemptID?: string): Promise<void>;
	signOut(): Promise<void>;
	/** Reloads the CLI's instance so it picks up new credentials. */
	dispose(): Promise<void>;
}

const IDLE: DeviceSignInState = { status: "idle" };
const ORG_IDLE: OrganizationSwitchState = { status: "idle" };

/**
 * The single required organization that should be authorized automatically right
 * after sign-in when Personal access is unavailable or locked, or `undefined`
 * when no single automatic target applies (personal allowed, already selected,
 * multiple organizations to choose from, or blocked).
 */
function singleRequiredOrganization(
	profile: KiloProfile | null,
): { readonly id: string; readonly name?: string } | undefined {
	if (!profile || profile.currentOrgId !== null) return undefined;
	const context = profile.clientContext;
	if (context) {
		if (context.status !== "available") return undefined;
		if (context.lockedOrganizationId !== null) {
			if (context.lockedOrganization?.status !== "available") return undefined;
			return { id: context.lockedOrganizationId, name: context.lockedOrganization.name };
		}
		if (context.hasPersonalAccount) return undefined;
	} else if (profile.profile.hasPersonalAccount !== false) {
		return undefined;
	}
	const orgs = profile.profile.organizations ?? [];
	if (orgs.length !== 1) return undefined;
	const only = orgs[0]!;
	return { id: only.id, name: only.name };
}

function organizationDisplayName(
	profile: KiloProfile | null,
	organizationId: string | null,
): string | undefined {
	if (organizationId === null) return "Personal";
	const lower = organizationId.toLowerCase();
	const listed = profile?.profile.organizations?.find((org) => org.id.toLowerCase() === lower);
	if (listed) return listed.name;
	const context = profile?.clientContext;
	if (
		context?.status === "available" &&
		context.lockedOrganizationId?.toLowerCase() === lower &&
		context.lockedOrganization?.name
	) {
		return context.lockedOrganization.name;
	}
	return undefined;
}

function organizationMatches(profile: KiloProfile | null, organizationId: string | null): boolean {
	if (!profile) return false;
	if (organizationId === null) {
		return profile.currentOrgId === null && profile.profile.hasPersonalAccount !== false;
	}
	return profile.currentOrgId?.toLowerCase() === organizationId.toLowerCase();
}
type ConfirmationOutcome = "confirmed" | "cancelled";
/**
 * What one account read proved: a still signed-out CLI, a signed-in one, or a
 * reply that cannot justify starting or attributing a sign-in (a transport
 * error, `pending`, an inactive or revocation-pending grant, or a stale read).
 */
type AuthoritativeReadOutcome =
	| { readonly kind: "signed_out"; readonly legacyAccount: boolean }
	| { readonly kind: "signed_in" }
	| { readonly kind: "other" };
type ReadOutcome = AuthoritativeReadOutcome | { readonly kind: "stale" };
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
	organizationSwitch: ORG_IDLE,
	refreshing: false,
	signOutError: null,
	legacyAccount: false,
};

/** The short public user code in a server's plain-URL instructions; excludes longer poll secrets. */
function parseDeviceCode(instructions: string | undefined): string | undefined {
	return instructions?.match(/code:\s*([A-Z0-9]{4}-[A-Z0-9]{4})(?=\s|$|[.,;)])/i)?.[1];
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

function organizationSwitchErrorMessage(error: unknown): string {
	if (error instanceof ManagedRateLimited) {
		return `Too many organization authorization attempts. Try again in ${error.retryAfterSeconds} seconds.`;
	}
	if (error instanceof ManagedAccountMismatch) {
		return "The browser approved organization authorization for a different Kilo account. Sign in to the matching account and try again.";
	}
	if (error instanceof ManagedAttemptEnded) {
		if (error.reason === "expired") {
			return "This organization authorization attempt expired. Try again.";
		}
		if (error.reason === "cancelled") {
			return "This organization authorization attempt was cancelled.";
		}
		if (error.reason === "denied") {
			return "Organization authorization was denied in your browser.";
		}
		return "This organization authorization attempt is no longer available. Try again.";
	}
	return errorMessage(error, "Could not switch Kilo organization.");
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
	/** The CLI reports an inconsistent credential store; only a sign-out resets it. */
	#storeRequiresSignOut = false;
	/**
	 * An abandoned attempt's reply went missing, so only a fresh account read can
	 * prove the CLI's state before another authorize starts. Cleared once a read
	 * proves a signed-in or plain signed-out CLI.
	 */
	#needsReconcile = false;
	/** Latest completed non-stale read outcome, tagged with its read sequence number. */
	#lastRead: { readonly seq: number; readonly outcome: AuthoritativeReadOutcome } | undefined;
	/** Active server-side cancellation, shared so a retry awaits it instead of racing a second DELETE. */
	#cancelling: { readonly attemptID: string; readonly promise: Promise<void> } | undefined;
	/** Monotonic counter for sign-out operations, independent of sign-in cancellations and restarts. */
	#signOutOp = 0;
	/** Active single-flight sign-out; coalesces overlapping calls and blocks enrollment until settled. */
	#signingOut: Promise<void> | undefined;
	/** Monotonic counter for managed organization switches. */
	#orgSwitch = 0;
	#orgAbort: AbortController | undefined;
	#orgAttemptID: string | undefined;
	#orgSwitching:
		| { readonly organizationId: string | null; readonly promise: Promise<{ switched: boolean }> }
		| undefined;
	/** Deferred single required-org auto-start when sign-in finished before the profile could load. */
	#pendingAutoOrgStart = false;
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
			this.#pendingAutoOrgStart = false;
			this.#storeRequiresSignOut = false;
			this.#abandonSignIn();
			this.#abandonOrganizationSwitch();
			// A read already in flight must not publish an account after the server went away.
			this.#reads += 1;
			this.#lastRead = undefined;
		}
		this.#set({
			connection,
			...(connection === "connected" ? {} : { legacyAccount: false, storeError: undefined }),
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
		if (this.#enrollmentBlocked() || !this.#state.legacyAccount || this.#state.signedIn === true) {
			return Promise.resolve({ signedIn: false });
		}
		return this.#startSignIn(true);
	}

	/** No enrollment may start while the grant is inactive, the store needs sign-out, or a sign-out is in flight/unfinished. */
	#enrollmentBlocked(): boolean {
		return (
			this.#inactive ||
			this.#storeRequiresSignOut ||
			this.#signingOut !== undefined ||
			this.#state.signOutError !== null
		);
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
				if (client) await this.#cancelAttempt(client, stale);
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
		const observed = await this.#readAuthoritative(client, () => this.#attempt === generation);
		if (this.#attempt !== generation) return { signedIn: false };
		// An unrelated host or CLI may have signed in; without attempt-scoped
		// proof this flow cannot attribute that sign-in to the app.
		if (observed.kind === "signed_in") return { signedIn: true };
		if (observed.kind === "signed_out") {
			if (this.#enrollmentBlocked()) return { signedIn: false };
			// The fresh read owns the pre-UTS marker: start the reconnect it names.
			return this.#runSignIn(observed.legacyAccount);
		}
		// Keep reconciliation required until a retry observes an authoritative state that
		// permits enrollment, even if an earlier signed-out read cleared the flag.
		this.#needsReconcile = true;
		if (observed.kind === "stale") return { signedIn: false };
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
		if (this.#enrollmentBlocked() || this.#state.deviceSignIn.busy === true) return;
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
			if (this.#enrollmentBlocked()) {
				this.#abandonSignIn();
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
			void this.#cancelAttempt(client, pending.attemptID).then(finish, (error: unknown) => {
				if (this.#confirmation !== pending) return;
				if (this.#enrollmentBlocked()) {
					this.#abandonSignIn();
					return;
				}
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
		void this.#cancelAttempt(client, attemptID).then(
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

	/**
	 * Switches to `organizationId` (or `null` for Personal) over the CLI's managed
	 * policy-scoped endpoints. Single-flight per target: calling again for the
	 * same in-flight target shares that flow; selecting a different target cancels
	 * the previous server attempt first.
	 */
	selectOrganization(organizationId: string | null): Promise<{ switched: boolean }> {
		const client = this.#options.client();
		if (
			this.#disposed ||
			!client ||
			this.#state.connection !== "connected" ||
			this.#state.signedIn !== true ||
			this.#enrollmentBlocked() ||
			this.#signInInProgress()
		) {
			return Promise.resolve({ switched: false });
		}
		if (
			this.#orgSwitching &&
			this.#orgSwitching.organizationId === organizationId &&
			this.#state.organizationSwitch.status !== "error"
		) {
			return this.#orgSwitching.promise;
		}
		if (
			this.#orgSwitching === undefined &&
			this.#orgAttemptID === undefined &&
			organizationMatches(this.#state.profile, organizationId)
		) {
			if (this.#state.organizationSwitch.status !== "idle") {
				this.#set({ organizationSwitch: ORG_IDLE });
			}
			return Promise.resolve({ switched: true });
		}
		this.#pendingAutoOrgStart = false;
		const op = this.#runOrganizationSwitch(client, organizationId).finally(() => {
			if (this.#orgSwitching?.promise === op) this.#orgSwitching = undefined;
		});
		this.#orgSwitching = { organizationId, promise: op };
		return op;
	}

	/** Cancels any active organization switch and notifies the CLI to drop its attempt. */
	cancelOrganizationSwitch(): void {
		const client = this.#options.client();
		const attemptID = this.#orgAttemptID;
		const wasActive =
			attemptID !== undefined ||
			this.#orgSwitching !== undefined ||
			this.#state.organizationSwitch.status !== "idle";
		this.#pendingAutoOrgStart = false;
		if (!wasActive) return;
		this.#abandonOrganizationSwitch();
		const generation = this.#orgSwitch;
		if (!client) return;
		if (attemptID !== undefined) {
			void client
				.cancelOrganization(attemptID)
				.catch(() => undefined)
				.finally(() => {
					if (this.#disposed || generation !== this.#orgSwitch) return;
					if (this.#options.client() === client) void this.#read(client);
				});
			return;
		}
		if (!this.#disposed) {
			void this.#read(client);
		}
	}

	/** Clears a failed organization switch error banner without affecting active flows. */
	dismissOrganizationError(): void {
		if (this.#state.organizationSwitch.status === "error") {
			this.#set({ organizationSwitch: ORG_IDLE });
		}
	}

	/** Ends any sign-in or organization switch and stops publishing state. */
	dispose(): void {
		this.#disposed = true;
		this.#signOutOp += 1;
		this.#signingOut = undefined;
		this.cancelSignIn();
		this.cancelOrganizationSwitch();
		// A disposed service can never retry a busy or failed confirmation cancel;
		// settle any held confirmation so `#runSignIn` and its references exit.
		this.#abandonSignIn();
	}

	signOut(): Promise<void> {
		if (this.#disposed) return Promise.resolve();
		if (this.#signingOut) return this.#signingOut;
		let resolveOp!: () => void;
		let rejectOp!: (error: unknown) => void;
		const op = new Promise<void>((resolve, reject) => {
			resolveOp = resolve;
			rejectOp = reject;
		});
		this.#signingOut = op;
		void this.#runSignOut(op).then(
			() => {
				if (this.#signingOut === op) this.#signingOut = undefined;
				resolveOp();
			},
			(error: unknown) => {
				if (this.#signingOut === op) this.#signingOut = undefined;
				rejectOp(error);
			},
		);
		return op;
	}

	async #runSignOut(op: Promise<void>): Promise<void> {
		const client = this.#options.client();
		if (!client) return;
		const signOutOp = ++this.#signOutOp;
		this.#pendingAutoOrgStart = false;
		this.#abandonSignIn();
		const pendingOrgAttempt = this.#orgAttemptID;
		this.#abandonOrganizationSwitch();
		if (pendingOrgAttempt !== undefined) {
			void client.cancelOrganization(pendingOrgAttempt).catch(() => undefined);
		}
		if (this.#disposed || this.#signOutOp !== signOutOp) return;
		this.#needsReconcile = false;
		// Invalidate any read that started before this sign-out.
		this.#reads += 1;
		this.#lastRead = undefined;
		let removed = false;
		try {
			await client.signOut();
			removed = true;
		} catch (error) {
			if (this.#signOutOp !== signOutOp) return;
			if (error instanceof ManagedSignOutFailed) {
				// A durable revocation fence can already report authenticated:false, so a read here
				// would publish signed-out. Keep the last state and let the retry notice lead.
				this.#reads += 1;
				this.#lastRead = undefined;
				this.#set({ signOutError: SIGN_OUT_RETRY_MESSAGE });
				return;
			}
			// Any other sign-out failure: verify with the CLI before treating the sign-out as done.
		}
		if (this.#signOutOp !== signOutOp) return;
		if (!removed) {
			if (this.#state.connection !== "connected") {
				this.#set({ signOutError: SIGN_OUT_RETRY_MESSAGE });
				return;
			}
			let observed: ReadOutcome;
			try {
				observed = await this.#readAuthoritative(client, () => this.#signOutOp === signOutOp);
			} catch {
				if (this.#signOutOp === signOutOp) this.#set({ signOutError: SIGN_OUT_RETRY_MESSAGE });
				return;
			}
			if (this.#signOutOp !== signOutOp) return;
			if (observed.kind !== "signed_out") {
				this.#set({ signOutError: SIGN_OUT_RETRY_MESSAGE });
				return;
			}
			// The fallback read already confirmed and published `signedIn: false` with no
			// DELETE left in flight; unlock enrollment immediately before disposing the CLI.
			this.#inactive = false;
			this.#storeRequiresSignOut = false;
			if (this.#signingOut === op) this.#signingOut = undefined;
			this.#options.onSignedOut();
			await client.dispose().catch(() => undefined);
			return;
		}
		this.#inactive = false;
		this.#storeRequiresSignOut = false;
		this.#options.onSignedOut();
		await client.dispose().catch(() => undefined);
		if (this.#signOutOp !== signOutOp) return;
		// Drop any read that overlapped the sign-out before publishing the confirmed outcome.
		this.#reads += 1;
		this.#lastRead = undefined;
		// DELETE and dispose finished: release the enrollment guard before publishing signed-out
		// so Sign in works immediately without waiting on the trailing status read.
		if (this.#signingOut === op) this.#signingOut = undefined;
		this.#set({
			signedIn: false,
			profile: null,
			profileError: null,
			signInExpired: false,
			signOutError: null,
			storeError: undefined,
		});
		await this.#read(client);
	}

	async #runSignIn(reconnect: boolean): Promise<{ signedIn: boolean }> {
		const client = this.#options.client();
		if (!client || this.#state.connection !== "connected") return { signedIn: false };
		const pendingOrgAttempt = this.#orgAttemptID;
		this.#abandonOrganizationSwitch();
		if (pendingOrgAttempt !== undefined) {
			void client.cancelOrganization(pendingOrgAttempt).catch(() => undefined);
		}
		const attempt = ++this.#attempt;
		const abort = new AbortController();
		this.#abort = abort;
		this.#attemptID = undefined;
		const current = () => attempt === this.#attempt;
		/** An attempt whose callback reply was lost, kept cancellable for Try again. */
		let unresolvedAttemptID: string | undefined;
		this.#set({ deviceSignIn: { status: "initiating" }, storeError: undefined });
		try {
			const { url, instructions, attemptID, expiresAt } = await client.authorize(
				reconnect ? { reconnect: true } : undefined,
				abort.signal,
			);
			if (!current()) {
				// Cancel while authorize was in flight: drop the late response without showing it,
				// and end the exact server attempt it names.
				this.#cancelLateAttempt(client, attemptID);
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
			const verifiedEmail = projection?.account.email;
			if (projection?.confirmationRequired) {
				if (this.#enrollmentBlocked()) {
					// Advance `#attempt` so `finally` leaves `attemptID` owned by `#cancelLateAttempt`.
					this.#abandonSignIn();
					this.#cancelLateAttempt(client, attemptID);
					return { signedIn: false };
				}
				let resolveConfirmation!: (outcome: ConfirmationOutcome) => void;
				const confirmation = new Promise<ConfirmationOutcome>((resolve) => {
					resolveConfirmation = resolve;
				});
				const held: HeldConfirmation = { attemptID, resolve: resolveConfirmation };
				this.#confirmation = held;
				this.#set({
					deviceSignIn: {
						status: "confirming",
						account: projection.account,
						attemptID,
						...(reconnect ? { reconnect: true } : {}),
					},
				});
				const outcome = await confirmation;
				if (this.#confirmation === held) this.#confirmation = undefined;
				if (!current() || outcome === "cancelled") return { signedIn: false };
			}
			// Approval happens in the browser; bring the person back to see it finish.
			this.#options.focusApp();
			this.#set({ deviceSignIn: { status: "finishing" } });
			await client.dispose().catch(() => undefined);
			await this.#read(client);
			if (!current()) return { signedIn: false };
			this.#set({ deviceSignIn: IDLE });
			const attributed =
				this.#state.signedIn === true &&
				this.#state.signOutError === null &&
				(verifiedEmail === undefined ||
					(this.#state.profile !== null &&
						this.#state.profile.profile.email.toLowerCase() === verifiedEmail.toLowerCase()));
			if (attributed) this.#options.onSignedIn();
			const canAutoStart = this.#state.signedIn === true && this.#state.signOutError === null;
			const requiredOrg = canAutoStart
				? singleRequiredOrganization(this.#state.profile)
				: undefined;
			this.#pendingAutoOrgStart = canAutoStart && this.#state.profile === null;
			if (requiredOrg) {
				// Start single required-org authorization immediately so SSO/personal-disabled
				// accounts flow straight into approval without leaving the app model-less.
				void this.selectOrganization(requiredOrg.id);
			}
			return { signedIn: attributed };
		} catch (error) {
			if (!current()) {
				if (error instanceof ManagedInvalidAuthorizeResponse) {
					this.#cancelLateAttempt(client, error.attemptID);
				}
				return { signedIn: false };
			}
			if (error instanceof ManagedReconnectRequired) {
				// The CLI only learns the legacy entry from auth status; publish it so the
				// reconnect action is offered instead of another ordinary sign-in.
				this.#set({ legacyAccount: true, deviceSignIn: IDLE });
				return { signedIn: false };
			}
			if (error instanceof ManagedAuthorizeFailed) {
				const cancelHeldAttempt = () => {
					const held = this.#attemptID;
					if (held === undefined) return;
					// Advance `#attempt` so `finally` leaves `held` owned by `#cancelLateAttempt`.
					this.#abandonSignIn();
					this.#cancelLateAttempt(client, held);
				};
				if (error.reason === "revocation_pending") {
					this.#reads += 1;
					this.#lastRead = undefined;
					this.#set({ signOutError: SIGN_OUT_RETRY_MESSAGE, deviceSignIn: IDLE });
					cancelHeldAttempt();
					return { signedIn: false };
				}
				if (error.reason === "already_signed_in") {
					// Leave `"initiating"` before reading so a 401 `/kilo/profile` triggers `#markExpired()`.
					this.#set({ deviceSignIn: { status: "finishing" } });
					await this.#readAuthoritative(client, current);
					if (!current()) return { signedIn: false };
					if (
						this.#enrollmentBlocked() ||
						this.#state.storeError !== undefined ||
						this.#state.signInExpired
					) {
						this.#set({ deviceSignIn: IDLE });
						cancelHeldAttempt();
						return { signedIn: false };
					}
					if (this.#state.signedIn === true && this.#state.signOutError === null) {
						this.#set({ deviceSignIn: IDLE });
						cancelHeldAttempt();
						return { signedIn: true };
					}
				}
				const storeError =
					error.reason !== undefined ? accountStoreErrorForReason(error.reason) : undefined;
				if (storeError?.canSignOut) {
					this.#reads += 1;
					this.#lastRead = undefined;
					this.#storeRequiresSignOut = true;
					this.#set({ storeError, deviceSignIn: IDLE });
					cancelHeldAttempt();
					return { signedIn: false };
				}
				if (storeError !== undefined) {
					this.#reads += 1;
					this.#lastRead = undefined;
					this.#set({ storeError });
				}
			}
			// A terminal attempt is dead; any other failure may leave the CLI holding
			// this attempt, so keep its id available to Cancel and for Try again.
			if (error instanceof ManagedInvalidAuthorizeResponse) {
				// Store before publishing so a synchronous Cancel listener sees the attempt id.
				this.#attemptID = error.attemptID;
				unresolvedAttemptID = error.attemptID;
			} else if (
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
			return { signedIn: false };
		} finally {
			if (this.#attempt === attempt) {
				this.#confirmation = undefined;
				this.#attemptID = unresolvedAttemptID;
				this.#abort = undefined;
			}
		}
	}

	#cancelAttempt(client: KiloAccountClient, attemptID: string): Promise<void> {
		if (this.#cancelling?.attemptID === attemptID) return this.#cancelling.promise;
		const promise = client.cancel(attemptID).finally(() => {
			if (this.#cancelling?.promise === promise) this.#cancelling = undefined;
		});
		this.#cancelling = { attemptID, promise };
		return promise;
	}

	#cancelLateAttempt(client: KiloAccountClient, attemptID: string): void {
		if (this.#disposed) {
			void this.#cancelAttempt(client, attemptID).catch(() => undefined);
			return;
		}
		const abandonedAt = this.#attempt;
		if (this.#attemptID === undefined) this.#attemptID = attemptID;
		void this.#cancelAttempt(client, attemptID).then(
			() => {
				if (this.#attempt === abandonedAt && this.#attemptID === attemptID) {
					this.#attemptID = undefined;
				}
			},
			() => {
				if (this.#disposed || this.#attempt !== abandonedAt) return;
				this.#needsReconcile = true;
				if (this.#attemptID === undefined) this.#attemptID = attemptID;
			},
		);
	}

	#abandonSignIn(): void {
		this.#attempt += 1;
		this.#abort?.abort();
		this.#abort = undefined;
		this.#confirmation?.resolve("cancelled");
		this.#confirmation = undefined;
		if (this.#state.deviceSignIn.status !== "idle") this.#set({ deviceSignIn: IDLE });
	}

	#abandonOrganizationSwitch(): void {
		this.#orgSwitch += 1;
		this.#orgAbort?.abort();
		this.#orgAbort = undefined;
		this.#orgAttemptID = undefined;
		this.#orgSwitching = undefined;
		if (this.#state.organizationSwitch.status !== "idle") {
			this.#set({ organizationSwitch: ORG_IDLE });
		}
	}

	async #runOrganizationSwitch(
		client: KiloAccountClient,
		organizationId: string | null,
	): Promise<{ switched: boolean }> {
		const staleAttempt = this.#orgAttemptID;
		this.#orgAbort?.abort();
		const generation = ++this.#orgSwitch;
		const abort = new AbortController();
		this.#orgAbort = abort;
		this.#orgAttemptID = undefined;
		const current = () => generation === this.#orgSwitch && !this.#disposed;
		const organizationName = organizationDisplayName(this.#state.profile, organizationId);
		const targetMeta = {
			organizationId,
			...(organizationName === undefined ? {} : { organizationName }),
		};
		this.#set({ organizationSwitch: { status: "starting", ...targetMeta } });

		if (staleAttempt !== undefined) {
			try {
				await client.cancelOrganization(staleAttempt);
			} catch (error) {
				if (current()) {
					this.#orgAttemptID = staleAttempt;
					this.#set({
						organizationSwitch: {
							status: "error",
							...targetMeta,
							error: errorMessage(error, "Could not cancel the previous organization switch."),
							retryable: true,
						},
					});
				}
				return { switched: false };
			}
			if (!current()) return { switched: false };
		}

		let neededInteraction = false;
		try {
			const started = await client.startOrganization(organizationId, abort.signal);
			if (!current()) {
				if (started.status === "pending") {
					void client.cancelOrganization(started.attemptID).catch(() => undefined);
				}
				return { switched: false };
			}
			if (started.status === "pending") {
				neededInteraction = true;
				this.#orgAttemptID = started.attemptID;
				if (started.kind === "device") {
					this.#options.openUrl(started.url);
					this.#set({
						organizationSwitch: {
							status: "waiting",
							kind: "device",
							...targetMeta,
							attemptID: started.attemptID,
							verificationUrl: started.url,
							code: started.code,
							expiresAt: started.expiresAt,
						},
					});
				} else {
					this.#set({
						organizationSwitch: {
							status: "waiting",
							kind: "browser",
							...targetMeta,
							attemptID: started.attemptID,
							verificationUrl: started.url,
						},
					});
				}
				await client.completeOrganization(started.attemptID, abort.signal);
				if (!current()) return { switched: false };
				this.#orgAttemptID = undefined;
			}
			if (neededInteraction) this.#options.focusApp();
			this.#set({ organizationSwitch: { status: "finishing", ...targetMeta } });
			await client.dispose().catch(() => undefined);
			if (!current()) return { switched: false };
			const readOutcome = await this.#readAuthoritative(client, current);
			if (!current()) return { switched: false };
			const confirmed =
				readOutcome.kind !== "stale" &&
				this.#state.signedIn === true &&
				organizationMatches(this.#state.profile, organizationId);
			if (confirmed) {
				this.#set({ organizationSwitch: ORG_IDLE });
				return { switched: true };
			}
			this.#set({
				organizationSwitch: {
					status: "error",
					...targetMeta,
					error: "Organization switch did not take effect. Try again.",
					retryable: true,
				},
			});
			return { switched: false };
		} catch (error) {
			if (!current()) {
				if (
					error instanceof ManagedInvalidOrganizationStartResponse &&
					error.attemptID !== undefined
				) {
					void client.cancelOrganization(error.attemptID).catch(() => undefined);
				}
				return { switched: false };
			}
			if (error instanceof ManagedInvalidOrganizationStartResponse) {
				void client.cancelOrganization(error.attemptID).catch(() => undefined);
				this.#set({
					organizationSwitch: {
						status: "error",
						...targetMeta,
						error: error.message,
						retryable: true,
					},
				});
				return { switched: false };
			}
			if (error instanceof KiloUnauthorizedError) {
				this.#markExpired();
				return { switched: false };
			}
			// A dropped or 500 reply during completion may hide a committed switch; reconcile once.
			const terminal =
				error instanceof ManagedAttemptEnded ||
				error instanceof ManagedAccountMismatch ||
				error instanceof ManagedRateLimited ||
				(error instanceof ManagedOrganizationError && !error.retryable);
			if (!terminal) {
				// Keep #orgAttemptID intact while reconciling so Cancel / Sign-out still cancels it on the CLI.
				const reconciled = await this.#readAuthoritative(client, current);
				if (!current()) return { switched: false };
				if (
					reconciled.kind !== "stale" &&
					this.#state.signedIn === true &&
					organizationMatches(this.#state.profile, organizationId)
				) {
					this.#orgAttemptID = undefined;
					await client.dispose().catch(() => undefined);
					if (!current()) return { switched: false };
					await this.#readAuthoritative(client, current);
					if (!current()) return { switched: false };
					this.#set({ organizationSwitch: ORG_IDLE });
					return { switched: true };
				}
			} else {
				this.#orgAttemptID = undefined;
			}
			const message = organizationSwitchErrorMessage(error);
			const retryable = error instanceof ManagedOrganizationError ? error.retryable : true;
			this.#set({
				organizationSwitch: {
					status: "error",
					...targetMeta,
					error: message,
					retryable,
				},
			});
			return { switched: false };
		} finally {
			if (this.#orgAbort === abort) this.#orgAbort = undefined;
		}
	}

	async #readAuthoritative(
		client: KiloAccountClient,
		stillCurrent: () => boolean,
	): Promise<ReadOutcome> {
		let beforeRead = this.#reads;
		let observed = await this.#read(client);
		for (
			let retries = 0;
			observed.kind === "stale" && retries < 2 && stillCurrent();
			retries += 1
		) {
			const latest = this.#lastRead;
			if (latest && latest.seq > beforeRead) {
				// A newer read completed while ours was in flight; use its authoritative outcome.
				return latest.outcome;
			}
			beforeRead = this.#reads;
			// Sequential retry: each attempt only runs if the prior read went stale.
			// react-doctor-disable-next-line react-doctor/async-await-in-loop
			observed = await this.#read(client);
		}
		return observed;
	}

	async #read(client: KiloAccountClient): Promise<ReadOutcome> {
		const read = ++this.#reads;
		const record = (outcome: AuthoritativeReadOutcome): AuthoritativeReadOutcome => {
			this.#lastRead = { seq: read, outcome };
			return outcome;
		};
		let status: ManagedAuthStatus;
		try {
			status = await client.authStatus();
		} catch {
			if (read !== this.#reads) return { kind: "stale" };
			// Unknown read errors keep any existing retry notice instead of clearing it.
			this.#set({ signedIn: false, profile: null, profileError: null });
			return record({ kind: "other" });
		}
		if (read !== this.#reads) return { kind: "stale" };
		const managed = status.managed;
		const legacyAccount = status.legacyAccount;
		const confirmedOutcome = managed.state === "signed_in" || managed.state === "signed_out";
		// Preserve a confirmed inactive grant across indeterminate reads; clear only on confirmed state.
		const inactive =
			managed.state === "failed" && managed.reason === "inactive"
				? true
				: confirmedOutcome
					? false
					: this.#inactive;
		this.#inactive = inactive;
		const observedStoreError =
			managed.state === "failed" ? accountStoreErrorForReason(managed.reason) : undefined;
		const storeRequiresSignOut =
			observedStoreError !== undefined
				? observedStoreError.canSignOut
				: confirmedOutcome
					? false
					: this.#storeRequiresSignOut;
		this.#storeRequiresSignOut = storeRequiresSignOut;
		const storeError =
			observedStoreError ??
			(confirmedOutcome
				? undefined
				: storeRequiresSignOut
					? this.#state.storeError?.canSignOut
						? this.#state.storeError
						: accountStoreErrorForReason("store_inconsistent")
					: undefined);
		const pending = managed.state === "failed" && managed.reason === "revocation_pending";
		// Clear the retry notice only on a confirmed signed-out CLI; a signed-in read proves credentials remain.
		const signOutError = pending
			? SIGN_OUT_RETRY_MESSAGE
			: managed.state === "signed_out"
				? null
				: (this.#state.signOutError ?? null);
		const accountStatus = { legacyAccount, signOutError, storeError };
		if (managed.state !== "signed_in") {
			// No active account. An inactive grant or inconsistent store is recoverable only by signing out.
			this.#set({
				...accountStatus,
				signedIn: false,
				profile: null,
				profileError: null,
				signInExpired: inactive,
			});
			if (
				(inactive || pending || storeRequiresSignOut) &&
				this.#confirmation &&
				this.#state.deviceSignIn.busy !== true
			) {
				// A held confirmation cannot proceed behind an inactive grant, broken store, or revocation fence;
				// abandon it so Account/Providers surfaces show sign-out recovery instead of a dead Confirm.
				this.#abandonSignIn();
			}
			// Only a plain signed-out CLI may start or attribute a sign-in; `pending`
			// and every failure (including a revocation fence) cannot.
			if (managed.state === "signed_out") {
				this.#needsReconcile = false;
				return record({ kind: "signed_out", legacyAccount });
			}
			return record({ kind: "other" });
		}
		let profile: KiloProfile;
		try {
			profile = await client.profile();
		} catch (error) {
			if (read !== this.#reads) return { kind: "stale" };
			// A 401 says Kilo no longer accepts the sign-in; any other failure is passing.
			// Not while a sign-in is storing new credentials, which are about to replace these.
			if (error instanceof KiloUnauthorizedError && !this.#signInInProgress()) {
				this.#markExpired(accountStatus);
				return record({ kind: "other" });
			}
			this.#set({
				...accountStatus,
				signedIn: true,
				profile: null,
				profileError: errorMessage(error, "Could not load your Kilo account"),
				signInExpired: false,
			});
			this.#needsReconcile = false;
			return record({ kind: "signed_in" });
		}
		if (read !== this.#reads) return { kind: "stale" };
		this.#set({
			...accountStatus,
			signedIn: true,
			profile,
			profileError: null,
			signInExpired: false,
		});
		this.#needsReconcile = false;
		if (this.#pendingAutoOrgStart && accountStatus.signOutError === null) {
			this.#pendingAutoOrgStart = false;
			const requiredOrg = singleRequiredOrganization(profile);
			if (requiredOrg) {
				void this.selectOrganization(requiredOrg.id);
			}
		}
		return record({ kind: "signed_in" });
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
		this.#pendingAutoOrgStart = false;
		const client = this.#options.client();
		const attemptID = this.#orgAttemptID;
		this.#abandonOrganizationSwitch();
		if (client && attemptID !== undefined) {
			void client.cancelOrganization(attemptID).catch(() => undefined);
		}
		this.#set({
			signedIn: false,
			profile: null,
			profileError: null,
			signInExpired: true,
			organizationSwitch: ORG_IDLE,
			...patch,
		});
	}

	#set(patch: Partial<AccountState>): void {
		if (this.#disposed) return;
		this.#state = { ...this.#state, ...patch };
		this.#options.onChange(this.#state);
	}
}
