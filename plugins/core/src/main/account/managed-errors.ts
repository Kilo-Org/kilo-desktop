import { z } from "zod";

import type { AccountStoreError } from "../../contracts";

/**
 * Typed failures the CLI's managed (UTS) account wire reports.
 */

/** The failure reasons the CLI's managed account wire can name. */
export const ManagedAccountFailure = z.enum([
	"account_busy",
	"account_mismatch",
	"already_signed_in",
	"browser_unavailable",
	"cancelled",
	"denied",
	"expired",
	"inactive",
	"invalid_request",
	"not_available_in_this_mode",
	"organization_access_blocked",
	"rate_limited",
	"reconnect_required",
	"revocation_pending",
	"sign_in_in_progress",
	"store_inconsistent",
	"store_prerequisite_absent",
	"store_unavailable",
	"unavailable",
]);

/** The wire reply from `POST /kilo/organization/start?scope=policy`. */
export const ManagedOrganizationStartResponse = z.union([
	z.object({ status: z.literal("completed") }),
	z.object({
		status: z.literal("pending"),
		attemptID: z.string().min(1),
		kind: z.literal("browser"),
		url: z.string(),
	}),
	z.object({
		status: z.literal("pending"),
		attemptID: z.string().min(1),
		kind: z.literal("device"),
		url: z.string(),
		completeUrl: z.string().optional(),
		code: z.string().min(1),
		expiresAt: z.number().finite(),
	}),
]);
export type ManagedOrganizationStart = z.output<typeof ManagedOrganizationStartResponse>;

/** The managed account status the CLI reports on auth-status. */
export const ManagedAccountState = z.discriminatedUnion("state", [
	z.object({ state: z.literal("pending") }),
	z.object({ state: z.literal("signed_out") }),
	z.object({ state: z.literal("signed_in"), displayName: z.string() }),
	z.object({
		state: z.literal("failed"),
		reason: ManagedAccountFailure,
		retryAfterSeconds: z.number().int().min(1).max(600).optional(),
	}),
]);
export type ManagedAccountStatus = z.output<typeof ManagedAccountState>;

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

/** Human-readable copy for structured failures returned by the CLI's managed sign-in endpoints. */
export const ACCOUNT_FAILURE_MESSAGES: Readonly<Record<string, string>> = {
	account_busy: "Another Kilo account operation is in progress. Try again in a moment.",
	already_signed_in:
		"A Kilo account is already signed in on this device. Sign out first, then try again.",
	browser_unavailable: "Could not start browser sign-in. Try again.",
	invalid_request: "Kilo could not start this sign-in request. Try again.",
	not_available_in_this_mode: "Kilo sign-in is not available in this session mode.",
	revocation_pending: SIGN_OUT_RETRY_MESSAGE,
	store_inconsistent:
		"Your saved Kilo credentials are incomplete or damaged. Sign out to reset them, then sign in again.",
	store_prerequisite_absent:
		"Kilo cannot access the system credential store required for this sign-in. Update or reinstall Kilo Desktop, or sign out in Kilo CLI and try again.",
	store_unavailable:
		"Kilo could not access the system credential store. Unlock your keychain and try again.",
	unavailable: "Kilo account service is temporarily unavailable. Try again shortly.",
};

/** Maps a CLI credential-store failure reason to structured recovery state, or `undefined`. */
export function accountStoreErrorForReason(reason: string): AccountStoreError | undefined {
	if (
		reason !== "store_inconsistent" &&
		reason !== "store_prerequisite_absent" &&
		reason !== "store_unavailable"
	) {
		return undefined;
	}
	return {
		reason,
		message: ACCOUNT_FAILURE_MESSAGES[reason]!,
		canSignOut: reason === "store_inconsistent",
	};
}

/** The CLI refused to start a managed sign-in with a structured failure reason. */
export class ManagedAuthorizeFailed extends Error {
	readonly reason: string | undefined;

	constructor(reason: string | undefined, message: string) {
		super(message);
		this.name = "ManagedAuthorizeFailed";
		this.reason = reason;
	}
}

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

/** An existing pre-UTS Kilo sign-in must go through the managed reconnect. */
export class ManagedReconnectRequired extends Error {
	constructor() {
		super("Reconnect the existing Kilo sign-in first.");
		this.name = "ManagedReconnectRequired";
	}
}

/** The managed callback completed for a different account than the trusted prior one. */
export class ManagedAccountMismatch extends Error {
	constructor() {
		super("That is a different Kilo account. This device stays disconnected.");
		this.name = "ManagedAccountMismatch";
	}
}

/** The managed attempt is no longer available to complete. */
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

/** The CLI started a managed attempt but returned an unusable verification URL. */
export class ManagedInvalidAuthorizeResponse extends Error {
	readonly attemptID: string;

	constructor(attemptID: string) {
		super("The Kilo CLI did not start a managed sign-in.");
		this.name = "ManagedInvalidAuthorizeResponse";
		this.attemptID = attemptID;
	}
}

/** The CLI started an organization switch attempt but returned an unusable reply or verification URL. */
export class ManagedInvalidOrganizationStartResponse extends Error {
	readonly attemptID: string | undefined;

	constructor(attemptID: string | undefined) {
		super("The Kilo CLI did not start organization authorization.");
		this.name = "ManagedInvalidOrganizationStartResponse";
		this.attemptID = attemptID;
	}
}

/** Reasons from the CLI that cannot succeed by retrying the same organization switch. */
const NON_RETRYABLE_ORG_REASONS: Readonly<Record<string, true>> = {
	organization_locked: true,
	locked_elsewhere: true,
	lock_conflict: true,
	locked_organization_access_blocked: true,
	organization_access_blocked: true,
	personal_account_disabled: true,
	organization_unknown: true,
	policy_update_required: true,
	policy_invalid: true,
	not_available_in_this_mode: true,
};

/** A typed failure reported by the CLI's managed organization-switch endpoints. */
export class ManagedOrganizationError extends Error {
	readonly reason: string | undefined;
	readonly retryable: boolean;

	constructor(reason: string | undefined, message: string, retryable?: boolean) {
		super(message);
		this.name = "ManagedOrganizationError";
		this.reason = reason;
		this.retryable =
			retryable ?? !(reason !== undefined && Object.hasOwn(NON_RETRYABLE_ORG_REASONS, reason));
	}
}
