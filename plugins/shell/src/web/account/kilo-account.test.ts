import { describe, expect, it } from "vitest";

import {
	formatBalance,
	formatPassShort,
	formatRenewalDate,
	initialsFor,
	isPersonalAccount,
	passUsagePercent,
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
