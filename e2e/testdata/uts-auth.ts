import { SIGNED_OUT_LAUNCH_ENV } from "./account.js";
import { SHOW_ONBOARDING_LAUNCH_ENV } from "./onboarding.js";

/**
 * The managed (UTS) Kilo account wire, as `e2e/utils/uts-auth-stub.ts` serves
 * it to the packaged app's main process. The wire bodies mirror the CLI's
 * routes and the shapes `plugins/core/src/main/account/kilo-client.ts` reads.
 */

/** The device page the default authorize answers with, code in its `code` parameter. */
export const UTS_DEVICE_URL = "https://uts.kilo.test/device?code=WXYZ-5678";
/** The code the account panel extracts from `UTS_DEVICE_URL`. */
export const UTS_DEVICE_CODE = "WXYZ-5678";
/** The attempt the default authorize answers with. */
export const UTS_ATTEMPT_ID = "att-happy-1";

/** A plain device page whose code only appears in its instructions, and no deadline. */
export const UTS_FALLBACK_URL = "https://uts.kilo.test/device";
export const UTS_FALLBACK_INSTRUCTIONS = "Enter code: FALL-9999";
export const UTS_FALLBACK_CODE = "FALL-9999";

/** The account narrow managed reconnects ask the person to confirm. */
export const UTS_DISPLAY_NAME = "Ada Lovelace";
export const UTS_EMAIL = "ada@example.com";
export const UTS_ORGANIZATION_EMAIL = "ada@acme.example";

/**
 * Launch env for a signed-out app whose account is read through the stub: the
 * lowercase `kilo_cli_token_issuer` is a case variant the Kilo server manager
 * must scrub before it starts the bundled CLI.
 */
export const UTS_AUTH_LAUNCH_ENV: Record<string, string> = {
	...SIGNED_OUT_LAUNCH_ENV,
	kilo_cli_token_issuer: "legacy",
};

/** Launch env for a fresh profile that shows first-run onboarding, signed out. */
export const UTS_ONBOARDING_LAUNCH_ENV: Record<string, string> = {
	...SHOW_ONBOARDING_LAUNCH_ENV,
	...SIGNED_OUT_LAUNCH_ENV,
};

/** The managed account statuses `GET /kilo/auth-status` can report. */
export const managedStatus = {
	signedOut: { state: "signed_out" },
	signedIn: { state: "signed_in", displayName: UTS_DISPLAY_NAME },
	inactive: { state: "failed", reason: "inactive" },
	revocationPending: { state: "failed", reason: "revocation_pending" },
} as const;

/** A personal Kilo account: a credit balance and an active Kilo Pass. */
export const personalProfile = {
	profile: {
		email: UTS_EMAIL,
		name: UTS_DISPLAY_NAME,
		hasPersonalAccount: true,
		organizations: null,
		selectedOrganizationId: null,
	},
	balance: { balance: 24.5 },
	kiloPass: {
		currentPeriodBaseCreditsUsd: 10,
		currentPeriodUsageUsd: 4,
		currentPeriodBonusCreditsUsd: 2,
		nextBillingAt: "2026-09-01T00:00:00.000Z",
	},
	currentOrgId: null,
} as const;

/** An organization account: balance only, so no Kilo Pass and no upsell. */
export const organizationProfile = {
	profile: {
		email: UTS_ORGANIZATION_EMAIL,
		name: UTS_DISPLAY_NAME,
		hasPersonalAccount: true,
		organizations: [{ id: "org-acme", name: "Acme", role: "owner" }],
		selectedOrganizationId: "org-acme",
	},
	balance: { balance: 15 },
	kiloPass: null,
	currentOrgId: "org-acme",
} as const;

/** A personal profile with a different balance, for the Refresh control. */
export function profileWithBalance(balance: number): unknown {
	return {
		...personalProfile,
		balance: { balance },
	};
}

/** The account a managed reconnect returns once it is confirmed. */
export const confirmedProjection = {
	displayName: UTS_DISPLAY_NAME,
	account: { email: UTS_EMAIL, name: UTS_DISPLAY_NAME },
	confirmationRequired: false,
} as const;

/** The account a managed reconnect holds for confirmation. */
export const heldProjection = {
	...confirmedProjection,
	confirmationRequired: true,
} as const;

/**
 * Every message the account surfaces show, mirroring
 * `plugins/core/src/main/account/managed-errors.ts` and the panels' fixed copy.
 */
export const utsAuthCopy = {
	notSignedIn: "Not signed in.",
	signedInAs: (email: string) => `Signed in as ${email}`,
	expired: "Your sign-in has expired or was revoked. Sign out, then sign in again.",
	profileUnavailable: "Your account is connected, but its profile could not be loaded.",
	signOutFence: "Sign-out didn’t finish; retry",
	confirmHeading: "Confirm this Kilo account",
	confirmAccount: `${UTS_DISPLAY_NAME} (${UTS_EMAIL})`,
	confirmBusy: "Confirming…",
	confirmAccountBusy: "Kilo could not confirm this account. Try again.",
	rateLimited: (seconds: number) => `Too many sign-in attempts. Try again in ${seconds} seconds.`,
	signInInProgress: "A Kilo sign-in is already in progress.",
	expiredAttempt: "This sign-in attempt expired.",
	deniedAttempt: "Kilo browser sign-in was denied.",
	cancelledAttempt: "This sign-in attempt was cancelled.",
	invalidAttempt: "This sign-in attempt is no longer available.",
	accountMismatch: "That is a different Kilo account. This device stays disconnected.",
	cancelFailed: "Kilo did not cancel the sign-in (HTTP 500).",
	onboardingSignInExpired: "Your Kilo sign-in has expired",
	onboardingSignOutFence: "Finish signing out of Kilo",
	connectHeading: "Connect your Kilo account",
	reconnectHeading: "Reconnect your Kilo account",
	signInWithKilo: "Sign in with Kilo",
	reconnectKilo: "Reconnect Kilo",
	gateSignIn: "Sign in",
	gateContinueInSettings: "Continue in Account settings",
	gateRetrySignOut: "Retry sign out",
	gateSignOut: "Sign out",
	gateReconnect: "Reconnect Kilo",
	notebooksGate: "Notebooks requires a Kilo account. Sign in to continue.",
	notebooksGateReconnect: "Notebooks requires reconnecting your previous Kilo sign-in.",
	notebooksGateActive: "Notebooks needs you to finish connecting Kilo in Account settings.",
	notebooksGateSignOutFence: "Notebooks needs you to finish signing out of Kilo.",
	environmentsGate: "Conda Environments requires a Kilo account. Sign in to continue.",
	environmentsGateExpired:
		"Conda Environments needs a fresh Kilo sign-in. Sign out, then connect again.",
} as const;

/** Where the signed-in account's links lead, as `openExternal` sees them. */
export const utsAuthLinks = {
	credits: "https://app.kilo.ai/credits",
	profile: "https://app.kilo.ai/profile",
} as const;

/**
 * Budgets. The account settles once the Kilo server (cold start on CI can take
 * over a minute) answers its first auth-status read.
 */
export const utsAuthTimeouts = {
	accountSettledMs: 120_000,
	serverRestartMs: 120_000,
	uiMs: 30_000,
	catalogMs: 45_000,
} as const;
