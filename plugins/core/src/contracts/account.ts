import { z } from "zod";

import { defineDomainObject, method } from "@kilo-desktop/kernel";

const nothing = z.undefined();

/** True while a Kilo account is signed in. */
export const SIGNED_IN_KEY = "kilo.core/signedIn";
/** True once the current terms of service are accepted on this device. */
export const TERMS_ACCEPTED_KEY = "kilo.core/termsAccepted";

/**
 * Identifies the terms the app asks users to accept. Bump it when the linked
 * terms change: the app stays gated until the new version is accepted.
 */
export const KILO_TERMS_VERSION = "2026-09-29";

export const KILO_TERMS_URL = "https://kilo.ai/terms";

export const organizationSchema = z.object({ id: z.string(), name: z.string(), role: z.string() });
export type KiloOrganization = z.output<typeof organizationSchema>;

export const clientContextSchema = z.discriminatedUnion("status", [
	z.object({
		status: z.literal("available"),
		organizations: z.array(z.object({ id: z.string(), managed: z.boolean() })),
		hasPersonalAccount: z.boolean(),
		lockedOrganizationId: z.string().nullable(),
		lockedOrganization: z
			.object({
				name: z.string(),
				status: z.enum(["available", "access_blocked"]),
			})
			.optional(),
	}),
	z.object({
		status: z.literal("locked_elsewhere"),
		reason: z.literal("locked_elsewhere"),
		message: z.string(),
	}),
	z.object({
		status: z.literal("conflict"),
		reason: z.literal("lock_conflict"),
		message: z.string(),
		organizations: z.array(z.object({ id: z.string(), name: z.string() })).optional(),
	}),
	z.object({
		status: z.literal("unavailable"),
		reason: z.enum(["context_unavailable", "context_invalid", "credential_rejected"]),
		message: z.string(),
	}),
]);
export type KiloClientContext = z.output<typeof clientContextSchema>;

export const profileSchema = z.object({
	profile: z.object({
		email: z.string(),
		name: z.string().optional(),
		organizations: z.array(organizationSchema).nullish(),
		selectedOrganizationId: z.string().nullish(),
		hasPersonalAccount: z.boolean().optional(),
	}),
	balance: z.object({ balance: z.number() }).nullable(),
	balanceScope: z.enum(["personal", "organization"]).optional(),
	kiloPass: z
		.object({
			currentPeriodBaseCreditsUsd: z.number(),
			currentPeriodUsageUsd: z.number(),
			currentPeriodBonusCreditsUsd: z.number(),
			nextBillingAt: z.string().nullable().optional(),
		})
		.nullable(),
	currentOrgId: z.string().nullable(),
	policyOrganization: z.literal(true).optional(),
	accountVersion: z.string().nullish(),
	clientContext: clientContextSchema.optional(),
});
export type KiloProfile = z.output<typeof profileSchema>;

/** Where a managed organization switch / SSO authorization is. */
export const organizationSwitchSchema = z.discriminatedUnion("status", [
	z.object({ status: z.literal("idle") }),
	z.object({
		status: z.literal("starting"),
		organizationId: z.string().nullable(),
		organizationName: z.string().optional(),
	}),
	z.object({
		status: z.literal("waiting"),
		kind: z.enum(["device", "browser"]),
		organizationId: z.string().nullable(),
		organizationName: z.string().optional(),
		attemptID: z.string(),
		verificationUrl: z.string(),
		code: z.string().optional(),
		expiresAt: z.number().optional(),
	}),
	z.object({
		status: z.literal("finishing"),
		organizationId: z.string().nullable(),
		organizationName: z.string().optional(),
	}),
	z.object({
		status: z.literal("error"),
		organizationId: z.string().nullable(),
		organizationName: z.string().optional(),
		error: z.string(),
		retryable: z.boolean(),
	}),
]);
export type OrganizationSwitchState = z.output<typeof organizationSwitchSchema>;

/** Where the device sign-in flow is: the code to show and the page to open while `waiting`. */
export const deviceSignInSchema = z.object({
	status: z.enum(["idle", "initiating", "waiting", "confirming", "finishing", "error"]),
	code: z.string().optional(),
	verificationUrl: z.string().optional(),
	/** When the CLI's device code deadline passes, as Unix milliseconds. */
	expiresAt: z.number().optional(),
	/** The account the CLI asks the person to confirm before attaching it. */
	account: z.object({ email: z.string(), name: z.string().nullable().optional() }).optional(),
	/** The exact managed attempt awaiting confirmation or still available to cancel after an error. */
	attemptID: z.string().optional(),
	/** This attempt is the explicit managed reconnect, not an ordinary sign-in. */
	reconnect: z.boolean().optional(),
	/** A confirm request is in flight; Confirm and Cancel are disabled until it settles. */
	busy: z.boolean().optional(),
	error: z.string().optional(),
});
export type DeviceSignInState = z.output<typeof deviceSignInSchema>;

/** A local Kilo credential-store failure that prevents sign-in until recovered. */
export const accountStoreErrorSchema = z.object({
	reason: z.enum(["store_inconsistent", "store_prerequisite_absent", "store_unavailable"]),
	message: z.string(),
	/** True when signing out clears the broken store so a fresh sign-in can succeed. */
	canSignOut: z.boolean(),
});
export type AccountStoreError = z.output<typeof accountStoreErrorSchema>;

export const accountStateSchema = z.object({
	/** Whether the Kilo server can be reached to read the account. */
	connection: z.enum(["pending", "connected", "unavailable"]),
	/** Null until known. */
	signedIn: z.boolean().nullable(),
	profile: profileSchema.nullable(),
	/** Signed in, but the profile could not be read. */
	profileError: z.string().nullable(),
	/** Kilo stopped accepting the sign-in, so it was signed out; cleared by the next sign-in. */
	signInExpired: z.boolean(),
	deviceSignIn: deviceSignInSchema,
	/** In-flight or failed managed organization switch / SSO authorization. */
	organizationSwitch: organizationSwitchSchema,
	refreshing: z.boolean(),
	/** A managed sign-out that did not finish; the account keeps its actual state until a retry. */
	signOutError: z.string().nullable(),
	/** The CLI's existing pre-UTS Kilo auth entry is present; presence only. */
	legacyAccount: z.boolean(),
	/** Local credential-store failure reported by the CLI; blocks sign-in until resolved. */
	storeError: accountStoreErrorSchema.optional(),
});
export type AccountState = z.output<typeof accountStateSchema>;

/**
 * The signed-in Kilo account. Credentials stay in the Kilo CLI; the app only
 * reads the account through the server. It is also the app's primary
 * identity (`kernel/identity-provider`).
 */
export const KiloAccount = defineDomainObject({
	id: "kilo.core/account",
	home: "main",
	description: "The signed-in Kilo account: profile, organisations, sign-in and sign-out.",
	state: accountStateSchema,
	methods: {
		/** Runs the device sign-in flow; resolves once it ends. Concurrent calls share one flow. */
		signIn: method(nothing, z.object({ signedIn: z.boolean() })),
		/** Reconnects an existing pre-UTS Kilo sign-in through the managed reconnect. */
		reconnect: method(nothing, z.object({ signedIn: z.boolean() })),
		/** Confirms the held managed reconnect for the named attempt. */
		confirmSignIn: method(z.object({ attemptID: z.string() }), nothing),
		cancelSignIn: method(nothing, nothing),
		/** Switches to an organization (or `null` for Personal), driving SSO consent when required. */
		selectOrganization: method(
			z.object({ organizationId: z.string().nullable() }),
			z.object({ switched: z.boolean() }),
		),
		/** Cancels an in-flight organization switch and its server-side consent attempt. */
		cancelOrganizationSwitch: method(nothing, nothing),
		/** Clears a failed organization switch error banner. */
		dismissOrganizationError: method(nothing, nothing),
		signOut: method(nothing, nothing),
		refresh: method(nothing, nothing),
	},
	events: {
		/** A sign-in completed in this app. */
		"signed-in": z.object({}),
		/** The person signed out in this app. */
		"signed-out": z.object({}),
	},
});

export const termsStateSchema = z.object({
	/** The version the app asks users to accept. */
	version: z.string(),
	accepted: z.boolean(),
	/** When the current version was first accepted (ms since epoch). */
	acceptedAt: z.number().nullable(),
});
export type TermsState = z.output<typeof termsStateSchema>;

/** Acceptance of the terms of service on this device. The Kilo server waits for it. */
export const KiloTerms = defineDomainObject({
	id: "kilo.core/terms",
	home: "main",
	description: "Acceptance of the terms of service on this device.",
	state: termsStateSchema,
	methods: {
		accept: method(z.object({ version: z.string() }), termsStateSchema),
	},
	events: {
		/** The current terms were accepted for the first time. */
		accepted: z.object({ version: z.string() }),
		/** An account signed in after acceptance; reported once per account. */
		linked: z.object({ version: z.string() }),
	},
});
