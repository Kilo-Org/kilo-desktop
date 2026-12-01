/**
 * Typed failures the managed (UTS) account wire can report. The legacy CLI has
 * none of these envelopes, so every path here stays dormant for it.
 */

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

/** The managed sign-out failed; the account keeps whatever state the CLI reports. */
export class ManagedSignOutFailed extends Error {
	readonly reason: string;

	constructor(reason: string) {
		super("Sign-out did not finish.");
		this.name = "ManagedSignOutFailed";
		this.reason = reason;
	}
}
