import type {
	DeviceSignInState,
	KiloOrganization,
	KiloProfile,
} from "@kilo-desktop/plugin-core/contracts";

/** Sentinel value for the personal (non-org) account in org selectors. */
export const PERSONAL_ORG_VALUE = "personal";

export const KILO_PROFILE_URL = "https://app.kilo.ai/profile";
export const KILO_CREDITS_URL = "https://app.kilo.ai/credits";
/** The Settings section that hosts the Kilo account panel (`kilo.shell/account`). */
export const ACCOUNT_SETTINGS_SECTION = "kilo.shell/account";

export type DeviceSignInStatus = DeviceSignInState["status"];

export type OrgOption = {
	readonly value: string;
	readonly label: string;
	readonly description?: string;
};

/** Whether the signed-in account can use Kilo Gateway as-is or must authorize an organization first. */
export type OrganizationAccessState =
	| { readonly status: "ready" }
	| {
			readonly status: "needs_authorization";
			readonly organizations: readonly KiloOrganization[];
			readonly locked: boolean;
	  }
	| { readonly status: "blocked"; readonly message: string }
	| { readonly status: "context_unavailable"; readonly message: string };

function formatOrganizationRole(role: string): string {
	return role
		.trim()
		.split(/[\s_-]+/)
		.filter(Boolean)
		.map((word) => `${word[0]?.toUpperCase() ?? ""}${word.slice(1).toLowerCase()}`)
		.join(" ");
}

const usdFormatter = new Intl.NumberFormat("en-US", {
	style: "currency",
	currency: "USD",
	minimumFractionDigits: 2,
	maximumFractionDigits: 2,
});
export function formatBalance(amount: number): string {
	return usdFormatter.format(amount);
}

export function formatPassShort(amount: number): string {
	return `$${Math.round(amount)}`;
}

/** Clamp pass usage to a 0–100 progress percentage. */
export function passUsagePercent(usageUsd: number, baseCreditsUsd: number): number {
	const base = Math.max(1, baseCreditsUsd);
	return Math.min(100, (usageUsd / base) * 100);
}

/** Two-letter avatar initials from a display name, falling back to the email. */
export function initialsFor(name: string | undefined, email: string): string {
	const source = name?.trim() || email;
	const parts = source.split(/\s+/).filter(Boolean);
	const first = parts[0];
	const last = parts[parts.length - 1];
	if (first && last && parts.length >= 2) {
		return `${first[0]}${last[0]}`.toUpperCase();
	}
	return source.slice(0, 2).toUpperCase();
}

/** Short renewal date ("Sep 1") for the Kilo Pass usage row. UTC keeps the ISO date part stable. */
export function formatRenewalDate(iso: string): string {
	const date = new Date(iso);
	if (Number.isNaN(date.getTime())) return "";
	return date.toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" });
}

export function sameOrganizationId(
	a: string | null | undefined,
	b: string | null | undefined,
): boolean {
	if (a == null || b == null) return a == null && b == null;
	return a.toLowerCase() === b.toLowerCase();
}

export function buildOrgOptions(profile: KiloProfile, personalLabel = "Personal"): OrgOption[] {
	const orgs = profile.profile.organizations ?? [];
	const context = profile.clientContext;
	if (context?.status === "available" && context.lockedOrganizationId !== null) {
		if (context.lockedOrganization?.status === "access_blocked") return [];
		const lockedId = context.lockedOrganizationId;
		const match = orgs.find((org) => sameOrganizationId(org.id, lockedId));
		if (match) {
			return [
				{
					value: match.id,
					label: match.name,
					description: formatOrganizationRole(match.role),
				},
			];
		}
		if (context.lockedOrganization) {
			return [{ value: lockedId, label: context.lockedOrganization.name }];
		}
		return [];
	}
	if (orgs.length === 0) return [];
	const personal =
		profile.profile.hasPersonalAccount !== false &&
		(context?.status !== "available" || context.hasPersonalAccount);
	return [
		...(personal ? [{ value: PERSONAL_ORG_VALUE, label: personalLabel }] : []),
		...orgs.map((org) => ({
			value: org.id,
			label: org.name,
			description: formatOrganizationRole(org.role),
		})),
	];
}

/**
 * The `<Select>` value for the active account scope, or `null` when an
 * organization is required and none is authorized yet so picking any option
 * triggers authorization.
 */
export function resolveCurrentOrgValue(profile: KiloProfile): string | null {
	if (profile.currentOrgId) {
		const matched = buildOrgOptions(profile).find((option) =>
			sameOrganizationId(option.value, profile.currentOrgId),
		);
		return matched ? matched.value : profile.currentOrgId;
	}
	const context = profile.clientContext;
	const locked = context?.status === "available" && context.lockedOrganizationId !== null;
	const personal =
		!locked &&
		profile.profile.hasPersonalAccount !== false &&
		(context?.status !== "available" || context.hasPersonalAccount);
	return personal ? PERSONAL_ORG_VALUE : null;
}

export function organizationIdFromValue(value: string): string | null {
	return value === PERSONAL_ORG_VALUE ? null : value;
}

export function activeOrganizationName(profile: KiloProfile | null): string | undefined {
	const id = profile?.currentOrgId;
	if (!profile || !id) return undefined;
	const lower = id.toLowerCase();
	const listed = profile.profile.organizations?.find((org) => org.id.toLowerCase() === lower);
	if (listed) return listed.name;
	if (
		profile.clientContext?.status === "available" &&
		profile.clientContext.lockedOrganizationId?.toLowerCase() === lower
	) {
		return profile.clientContext.lockedOrganization?.name;
	}
	return undefined;
}

export function resolveOrganizationAccess(profile: KiloProfile | null): OrganizationAccessState {
	if (!profile) return { status: "ready" };
	const context = profile.clientContext;
	const orgs = profile.profile.organizations ?? [];
	if (context) {
		if (context.status === "conflict" || context.status === "locked_elsewhere") {
			return { status: "blocked", message: context.message };
		}
		if (context.status === "unavailable") {
			return { status: "context_unavailable", message: context.message };
		}
		if (context.lockedOrganizationId !== null) {
			if (context.lockedOrganization?.status === "access_blocked") {
				return {
					status: "blocked",
					message: `Access to ${context.lockedOrganization.name} is blocked. Contact an organization administrator.`,
				};
			}
			if (profile.currentOrgId?.toLowerCase() !== context.lockedOrganizationId.toLowerCase()) {
				const requiredOrg: KiloOrganization = orgs.find(
					(org) => org.id.toLowerCase() === context.lockedOrganizationId!.toLowerCase(),
				) ?? {
					id: context.lockedOrganizationId,
					name: context.lockedOrganization?.name ?? "your organization",
					role: "member",
				};
				return { status: "needs_authorization", organizations: [requiredOrg], locked: true };
			}
			return { status: "ready" };
		}
		if (!context.hasPersonalAccount && profile.currentOrgId === null) {
			if (orgs.length === 0) {
				return {
					status: "blocked",
					message:
						"Personal account access is disabled and no organizations are available for this account.",
				};
			}
			return { status: "needs_authorization", organizations: orgs, locked: false };
		}
		return { status: "ready" };
	}
	if (profile.currentOrgId === null && profile.profile.hasPersonalAccount === false) {
		if (orgs.length === 0) {
			return {
				status: "blocked",
				message:
					"Personal account access is disabled and no organizations are available for this account.",
			};
		}
		return { status: "needs_authorization", organizations: orgs, locked: false };
	}
	return { status: "ready" };
}

export function isPersonalAccount(profile: KiloProfile): boolean {
	return (profile.currentOrgId ?? null) === null && profile.profile.hasPersonalAccount !== false;
}
