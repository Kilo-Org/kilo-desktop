import type { AccountState, DeviceSignInState, KiloProfile } from "../../contracts";
import type { ManagedAccountStatus } from "./managed-errors";
import { ManagedRateLimited, ManagedSignOutFailed, SIGN_OUT_RETRY_MESSAGE } from "./managed-errors";

/** The Kilo server answered a request with 401. */
export class KiloUnauthorizedError extends Error {}

/** The account status the CLI's managed (UTS) wire reports. */
export interface ManagedAuthStatus {
	readonly managed: ManagedAccountStatus;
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
	authorize(): Promise<{
		readonly url: string;
		readonly instructions?: string | undefined;
		/** The managed attempt the server can cancel and complete by id. */
		readonly attemptID: string;
	}>;
	/** Resolves once the person approves in the browser. */
	callback(signal: AbortSignal, attemptID: string): Promise<void>;
	/** Cancels the managed attempt on the server. */
	cancel(attemptID: string): Promise<void>;
	signOut(): Promise<void>;
	/** Reloads the CLI's instance so it picks up new credentials. */
	dispose(): Promise<void>;
}

export const DEVICE_CODE_LIFETIME_SECONDS = 900;
const IDLE: DeviceSignInState = { status: "idle" };

export const INITIAL_ACCOUNT: AccountState = {
	connection: "pending",
	signedIn: null,
	profile: null,
	profileError: null,
	signInExpired: false,
	deviceSignIn: IDLE,
	refreshing: false,
	signOutError: null,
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
	#signingIn: Promise<{ signedIn: boolean }> | undefined;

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
		}
		this.#set({ connection });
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
		this.#signingIn ??= this.#runSignIn().finally(() => (this.#signingIn = undefined));
		return this.#signingIn;
	}

	cancelSignIn(): void {
		const attemptID = this.#attemptID;
		const client = this.#options.client();
		this.#attemptID = undefined;
		this.#abandonSignIn();
		if (attemptID !== undefined && client) void client.cancel(attemptID).catch(() => undefined);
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

	async #runSignIn(): Promise<{ signedIn: boolean }> {
		const client = this.#options.client();
		if (!client || this.#state.connection !== "connected") return { signedIn: false };
		const attempt = ++this.#attempt;
		const abort = new AbortController();
		this.#abort = abort;
		this.#attemptID = undefined;
		const current = () => attempt === this.#attempt;
		this.#set({ deviceSignIn: { status: "initiating" } });
		try {
			const { url, instructions, attemptID } = await client.authorize();
			if (!current()) {
				// Cancel while authorize was in flight: drop the late response without showing it,
				// and end the exact server attempt it names.
				void client.cancel(attemptID).catch(() => undefined);
				return { signedIn: false };
			}
			this.#attemptID = attemptID;
			const code = deviceUserCode({ url, instructions });
			this.#set({
				deviceSignIn: {
					status: "waiting",
					...(code !== undefined ? { code } : {}),
					verificationUrl: url,
					expiresIn: DEVICE_CODE_LIFETIME_SECONDS,
				},
			});
			await client.callback(abort.signal, attemptID);
			if (!current()) return { signedIn: false };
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
				this.#set({
					deviceSignIn: {
						status: "error",
						error:
							error instanceof ManagedRateLimited
								? error.userMessage
								: errorMessage(error, "Sign-in failed"),
					},
				});
			}
			return { signedIn: false };
		} finally {
			if (this.#attempt === attempt) this.#attemptID = undefined;
			if (this.#abort === abort) this.#abort = undefined;
		}
	}

	#abandonSignIn(): void {
		this.#attempt += 1;
		this.#abort?.abort();
		this.#abort = undefined;
		if (this.#state.deviceSignIn.status !== "idle") this.#set({ deviceSignIn: IDLE });
	}

	async #read(client: KiloAccountClient): Promise<void> {
		const read = ++this.#reads;
		let status: ManagedAuthStatus;
		try {
			status = await client.authStatus();
		} catch {
			if (read !== this.#reads) return;
			// Unknown read errors keep any existing retry notice instead of clearing it.
			this.#set({ signedIn: false, profile: null, profileError: null });
			return;
		}
		if (read !== this.#reads) return;
		const managed = status.managed;
		const pending = managed.state === "failed" && managed.reason === "revocation_pending";
		// Clear the retry notice only on a confirmed outcome; a durable fence survives restarts.
		const signOutError = pending
			? SIGN_OUT_RETRY_MESSAGE
			: managed.state === "signed_in" || managed.state === "signed_out"
				? null
				: (this.#state.signOutError ?? null);
		if (managed.state !== "signed_in") {
			// No credentials (signed out here or in another Kilo app): nothing is left to call expired.
			this.#set({
				signedIn: false,
				profile: null,
				profileError: null,
				signInExpired: false,
				signOutError,
			});
			return;
		}
		let profile: KiloProfile;
		try {
			profile = await client.profile();
		} catch (error) {
			if (read !== this.#reads) return;
			// A 401 says Kilo no longer accepts the sign-in; any other failure is passing.
			// Not while a sign-in is storing new credentials, which are about to replace these.
			if (error instanceof KiloUnauthorizedError && !this.#signInInProgress()) {
				this.#markExpired({ signOutError });
				return;
			}
			this.#set({
				signedIn: true,
				profile: null,
				profileError: errorMessage(error, "Could not load your Kilo account"),
				signInExpired: false,
				signOutError,
			});
			return;
		}
		if (read !== this.#reads) return;
		this.#set({ signedIn: true, profile, profileError: null, signInExpired: false, signOutError });
	}

	#signInInProgress(): boolean {
		const status = this.#state.deviceSignIn.status;
		return status === "initiating" || status === "waiting";
	}

	/**
	 * The credentials stay: every Kilo app on the machine shares them, and the
	 * Kilo CLI and VS Code keep them too. Signing in again replaces them.
	 */
	#markExpired(patch: Partial<Pick<AccountState, "signOutError">> = {}): void {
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
