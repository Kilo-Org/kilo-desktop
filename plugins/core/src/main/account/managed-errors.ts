import { z } from "zod";

/**
 * Typed failures the managed (UTS) account wire can report. The legacy CLI has
 * none of these envelopes, so every path here stays dormant for it.
 */

export { ManagedAccountFailure, ManagedAccountState } from "../../contracts";
export type { ManagedAccountStatus } from "../../contracts";

/** The account a managed attempt attached, or asks the person to confirm first. */
export const ManagedReconnectProjection = z.object({
	displayName: z.string(),
	account: z.object({ email: z.string(), name: z.string().nullable().optional() }),
	confirmationRequired: z.boolean(),
});
export type ManagedReconnectProjection = z.output<typeof ManagedReconnectProjection>;

/** The CLI's own bound for a rate-limit interval. */
export const MAX_RETRY_AFTER_SECONDS = 600;
/** Used when the managed wire says rate-limited without naming an interval. */
export const DEFAULT_RETRY_AFTER_SECONDS = 60;

export const SIGN_OUT_RETRY_MESSAGE = "Sign-out didn’t finish; retry";

function boundedSeconds(seconds: number): number {
	return Math.min(MAX_RETRY_AFTER_SECONDS, Math.max(1, Math.floor(seconds)));
}

/** The managed sign-in admission refused this attempt for a bounded interval. */
export class ManagedRateLimited extends Error {
	readonly retryAfterSeconds: number;

	constructor(seconds: number) {
		super("Too many sign-in attempts.");
		this.name = "ManagedRateLimited";
		this.retryAfterSeconds = boundedSeconds(seconds);
	}

	get userMessage(): string {
		return `Too many sign-in attempts. Try again in ${this.retryAfterSeconds} seconds.`;
	}
}

/** A managed sign-in is already running here or in another host. */
export class ManagedSignInInProgress extends Error {
	constructor() {
		super("A Kilo sign-in is already in progress.");
		this.name = "ManagedSignInInProgress";
	}
}

/** The managed callback completed for a different account than the trusted prior one. */
export class ManagedAccountMismatch extends Error {
	constructor() {
		super("That is a different Kilo account. This device stays disconnected.");
		this.name = "ManagedAccountMismatch";
	}
}

export class ManagedAttemptEnded extends Error {
	constructor(readonly reason: "expired" | "cancelled" | "invalid_request" | "denied") {
		super(
			reason === "expired"
				? "This sign-in attempt expired."
				: reason === "cancelled"
					? "This sign-in attempt was cancelled."
					: reason === "denied"
						? "Kilo browser sign-in was denied."
						: "This sign-in attempt is no longer available.",
		);
		this.name = "ManagedAttemptEnded";
	}
}

/** The managed sign-out failed; the account keeps whatever state the CLI reports. */
export class ManagedSignOutFailed extends Error {
	readonly reason: string;

	constructor(reason: string) {
		super("Sign-out did not finish.");
		this.name = "ManagedSignOutFailed";
		this.reason = reason;
	}
}
