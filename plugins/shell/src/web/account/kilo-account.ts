import type { DeviceSignInState, KiloProfile } from "@kilo-desktop/plugin-core/contracts";

export const KILO_PROFILE_URL = "https://app.kilo.ai/profile";
export const KILO_CREDITS_URL = "https://app.kilo.ai/credits";
/** The Settings section that hosts the Kilo account panel (`kilo.shell/account`). */
export const ACCOUNT_SETTINGS_SECTION = "kilo.shell/account";

export type DeviceSignInStatus = DeviceSignInState["status"];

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

export function isPersonalAccount(profile: KiloProfile): boolean {
	return (profile.currentOrgId ?? null) === null && profile.profile.hasPersonalAccount !== false;
}
