import { describe, expect, it } from "vitest";

import {
	activeOrganizationName,
	buildOrgOptions,
	formatBalance,
	formatPassShort,
	formatRenewalDate,
	initialsFor,
	isPersonalAccount,
	organizationIdFromValue,
	passUsagePercent,
	PERSONAL_ORG_VALUE,
	resolveCurrentOrgValue,
	resolveOrganizationAccess,
} from "./kilo-account";
import type { KiloProfile } from "@kilo-desktop/plugin-core/contracts";

const baseProfile = (overrides: Partial<KiloProfile> = {}): KiloProfile => ({
	profile: {
		email: "user@example.com",
		name: "User",
		organizations: [
			{ id: "org-1", name: "Acme", role: "admin" },
			{ id: "org-2", name: "Beta", role: "member" },
		],
		hasPersonalAccount: true,
	},
	balance: { balance: 12.5 },
	kiloPass: {
		currentPeriodBaseCreditsUsd: 20,
		currentPeriodUsageUsd: 5,
		currentPeriodBonusCreditsUsd: 1,
		nextBillingAt: "2026-09-01T00:00:00.000Z",
	},
	currentOrgId: null,
	...overrides,
});

describe("account helpers", () => {
	it("detects the personal account", () => {
		expect(isPersonalAccount(baseProfile())).toBe(true);
		expect(isPersonalAccount(baseProfile({ currentOrgId: "org-1" }))).toBe(false);
	});

	it("builds organization options and omits Personal when personal access is disabled", () => {
		const both = buildOrgOptions(baseProfile());
		expect(both.map((o) => o.value)).toEqual([PERSONAL_ORG_VALUE, "org-1", "org-2"]);
		expect(resolveCurrentOrgValue(baseProfile())).toBe(PERSONAL_ORG_VALUE);
		expect(organizationIdFromValue(PERSONAL_ORG_VALUE)).toBeNull();
		expect(organizationIdFromValue("org-1")).toBe("org-1");

		const disabled = baseProfile({
			profile: {
				...baseProfile().profile,
				hasPersonalAccount: false,
			},
			currentOrgId: null,
			clientContext: {
				status: "available",
				organizations: [
					{ id: "org-1", managed: true },
					{ id: "org-2", managed: false },
				],
				hasPersonalAccount: false,
				lockedOrganizationId: null,
			},
		});
		expect(buildOrgOptions(disabled).map((o) => o.value)).toEqual(["org-1", "org-2"]);
		expect(resolveCurrentOrgValue(disabled)).toBeNull();
		expect(resolveOrganizationAccess(disabled)).toEqual({
			status: "needs_authorization",
			organizations: disabled.profile.organizations,
			locked: false,
		});
	});

	it("resolves locked, blocked, unavailable, and authorized organization states", () => {
		const locked = baseProfile({
			currentOrgId: null,
			clientContext: {
				status: "available",
				organizations: [{ id: "org-1", managed: true }],
				hasPersonalAccount: false,
				lockedOrganizationId: "org-1",
				lockedOrganization: { name: "Acme", status: "available" },
			},
		});
		expect(resolveOrganizationAccess(locked)).toMatchObject({
			status: "needs_authorization",
			locked: true,
			organizations: [{ id: "org-1", name: "Acme" }],
		});

		const blocked = baseProfile({
			currentOrgId: null,
			clientContext: {
				status: "available",
				organizations: [{ id: "org-1", managed: true }],
				hasPersonalAccount: false,
				lockedOrganizationId: "org-1",
				lockedOrganization: { name: "Acme", status: "access_blocked" },
			},
		});
		expect(resolveOrganizationAccess(blocked)).toMatchObject({ status: "blocked" });
		expect(buildOrgOptions(blocked)).toEqual([]);

		const conflict = baseProfile({
			currentOrgId: null,
			clientContext: {
				status: "conflict",
				reason: "lock_conflict",
				message: "Multiple organizations restrict this account.",
			},
		});
		expect(resolveOrganizationAccess(conflict)).toEqual({
			status: "blocked",
			message: "Multiple organizations restrict this account.",
		});

		const unavailable = baseProfile({
			currentOrgId: null,
			clientContext: {
				status: "unavailable",
				reason: "context_unavailable",
				message: "Context temporarily unavailable.",
			},
		});
		expect(resolveOrganizationAccess(unavailable)).toEqual({
			status: "context_unavailable",
			message: "Context temporarily unavailable.",
		});

		expect(activeOrganizationName(baseProfile({ currentOrgId: "org-1" }))).toBe("Acme");

		const lockedMulti = baseProfile({
			currentOrgId: "ORG-1",
			clientContext: {
				status: "available",
				organizations: [
					{ id: "org-1", managed: true },
					{ id: "org-2", managed: false },
				],
				hasPersonalAccount: false,
				lockedOrganizationId: "org-1",
				lockedOrganization: { name: "Acme", status: "available" },
			},
		});
		expect(buildOrgOptions(lockedMulti)).toEqual([
			{ value: "org-1", label: "Acme", description: "Admin" },
		]);
		expect(resolveCurrentOrgValue(lockedMulti)).toBe("org-1");
	});
});

describe("balance and pass formatting", () => {
	it("formats currency helpers", () => {
		expect(formatBalance(12.5)).toBe("$12.50");
		expect(formatBalance(3435.92)).toBe("$3,435.92");
		expect(formatPassShort(12.4)).toBe("$12");
	});

	it("clamps pass usage percent", () => {
		expect(passUsagePercent(5, 20)).toBe(25);
		expect(passUsagePercent(50, 20)).toBe(100);
		expect(passUsagePercent(1, 0)).toBe(100);
	});

	it("derives avatar initials", () => {
		expect(initialsFor("Dev User", "dev@anaconda.com")).toBe("DU");
		expect(initialsFor(" Madonna ", "m@example.com")).toBe("MA");
		expect(initialsFor(undefined, "dev@anaconda.com")).toBe("DE");
	});

	it("formats the pass renewal date", () => {
		expect(formatRenewalDate("2026-09-01T00:00:00.000Z")).toMatch(/Sep 1|1 Sep/);
		expect(formatRenewalDate("not-a-date")).toBe("");
	});
});
