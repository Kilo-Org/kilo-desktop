import { readFileSync } from "node:fs";
import path from "node:path";

import {
	click,
	expectElementToBeDisabled,
	expectElementToBeEnabled,
	expectElementToBeHidden,
	expectElementToBeVisible,
	expectElementToContainText,
	expectElementToHaveAttribute,
	expectElementToHaveText,
	getAttribute,
	getLocator,
	getLocatorByTestId,
	isElementVisible,
} from "@anaconda/playwright-utils";
import { expect, type ElectronApplication } from "@playwright/test";

import { utsAuthCopy, utsAuthTimeouts } from "../../testdata/uts-auth.js";
import { callDomainObject } from "../../utils/kernel-bridge.js";
import { repoRoot } from "../../utils/paths.js";
import { UTS_BRIDGE_KEYS } from "../../utils/uts-auth-stub.js";

/** The device panel's own controls, which the Account, Providers and onboarding views share. */
const DEVICE_PANEL = '[data-qa-id="kilo-account-device-auth"]';

/** The Kilo CLI version kilo.core pins for every platform package. */
function pinnedCliVersion(): string {
	const manifest = JSON.parse(
		readFileSync(path.join(repoRoot, "plugins/core/package.json"), "utf8"),
	) as { optionalDependencies?: Record<string, string> };
	const pins = new Set(
		Object.entries(manifest.optionalDependencies ?? {})
			.filter(([name]) => name.startsWith("@kilocode/cli-"))
			.map(([, version]) => version),
	);
	const [version] = pins;
	if (version === undefined || pins.size !== 1) {
		throw new Error("plugins/core should pin one Kilo CLI version for every platform");
	}
	return version;
}

/**
 * Every surface the managed (UTS) Kilo account draws: Settings → Account, the
 * Kilo Gateway card under AI Providers, the sidebar dock, the Notebooks and
 * Conda Environments sign-in gates, first-run onboarding, and the OS hand-offs
 * (browser URLs and clipboard) the account actions make.
 */
export class UtsAuthPage {
	constructor(private readonly app: ElectronApplication) {}

	private readonly kiloRow = () => getLocatorByTestId("account-kilo-row");
	private readonly settledKiloRow = () =>
		getLocator('[data-qa-id="account-kilo-row"]:not([data-state="loading"])');
	private readonly kiloStatus = () => getLocatorByTestId("account-kilo-status");
	private readonly kiloEmail = () => getLocatorByTestId("account-kilo-email");
	private readonly signInButton = () => getLocatorByTestId("account-kilo-sign-in");
	private readonly reconnectButton = () => getLocatorByTestId("account-kilo-reconnect");
	private readonly signOutButton = () => getLocatorByTestId("account-kilo-sign-out");
	private readonly signOutBanner = () => getLocatorByTestId("account-kilo-signout-error");
	private readonly signOutMessage = () => getLocatorByTestId("account-kilo-signout-message");
	private readonly signOutRetry = () => getLocatorByTestId("account-kilo-signout-retry");

	private readonly devicePanel = () => getLocatorByTestId("kilo-account-device-auth");
	private readonly deviceCode = () => getLocatorByTestId("kilo-account-device-code");
	private readonly deviceError = () => getLocatorByTestId("kilo-account-device-error");
	private readonly deviceRetry = () => getLocatorByTestId("kilo-account-retry");
	private readonly deviceCancel = () => getLocatorByTestId("kilo-account-cancel");
	private readonly copyCode = () => getLocatorByTestId("kilo-account-copy-code");
	private readonly copyLink = () => getLocatorByTestId("kilo-account-copy-url");
	private readonly openBrowser = () => getLocatorByTestId("kilo-account-open-browser");
	private readonly confirmButton = () => getLocatorByTestId("kilo-account-confirm");
	private readonly confirmError = () => getLocatorByTestId("kilo-account-confirm-error");
	private readonly countdown = () => getLocator(`${DEVICE_PANEL} [aria-label$="remaining"]`);

	private readonly balance = () => getLocatorByTestId("kilo-account-balance-value");
	private readonly passBar = () => getLocatorByTestId("kilo-account-pass-bar");
	private readonly passUpsell = () => getLocatorByTestId("kilo-account-get-pass");
	private readonly organizationControls = () => getLocator('[data-qa-id^="kilo-account-org"]');
	private readonly refreshBalance = () => getLocatorByTestId("kilo-account-refresh");
	private readonly topUp = () => getLocatorByTestId("kilo-account-top-up");
	private readonly dashboard = () => getLocatorByTestId("kilo-account-dashboard");
	private readonly profileError = () => getLocatorByTestId("kilo-account-profile-error");
	private readonly profileRetry = () => getLocatorByTestId("kilo-account-profile-retry");

	private readonly gatewayRow = () => getLocatorByTestId("kilo-providers-row-kilo");
	private readonly settledGatewayRow = () =>
		getLocator('[data-qa-id="kilo-providers-row-kilo"]:not([data-state="loading"])');
	private readonly gatewayEmail = () => getLocatorByTestId("kilo-account-email");
	private readonly gatewayLogin = () => getLocatorByTestId("kilo-account-login");
	private readonly gatewayReconnect = () => getLocatorByTestId("kilo-account-reconnect");
	private readonly gatewayLogout = () => getLocatorByTestId("kilo-account-logout");
	private readonly gatewaySignOutBanner = () => getLocatorByTestId("kilo-provider-signout-error");
	private readonly gatewaySignOutMessage = () =>
		getLocatorByTestId("kilo-provider-signout-message");
	private readonly gatewaySignOutRetry = () => getLocatorByTestId("kilo-provider-signout-retry");

	private readonly sidebarAccount = () => getLocatorByTestId("sidebar-kilo-account");
	private readonly sidebarSignIn = () => getLocatorByTestId("sidebar-kilo-login");
	private readonly sidebarSignOut = () => getLocatorByTestId("sidebar-kilo-logout");
	private readonly sidebarSignOutRetry = () => getLocatorByTestId("sidebar-kilo-signout-retry");
	private readonly sidebarSigningIn = () => getLocatorByTestId("sidebar-kilo-signing-in");
	private readonly sidebarProfileError = () => getLocatorByTestId("sidebar-kilo-profile-error");
	private readonly sidebarOrgRequired = () => getLocatorByTestId("sidebar-kilo-org-required");
	private readonly sidebarAuthorizingOrg = () => getLocatorByTestId("sidebar-kilo-authorizing-org");
	private readonly sidebarMenuSettings = () => getLocatorByTestId("sidebar-kilo-settings");

	private readonly orgSelect = () => getLocatorByTestId("kilo-account-org");
	private readonly orgRequiredBanner = () => getLocatorByTestId("kilo-account-org-required");
	private readonly orgAuthorizeButton = () => getLocatorByTestId("kilo-account-org-authorize");
	private readonly orgAuthPanel = () => getLocatorByTestId("kilo-account-org-auth");
	private readonly orgDeviceCode = () => getLocatorByTestId("kilo-account-org-device-code");
	private readonly orgCopyCode = () => getLocatorByTestId("kilo-account-org-copy-code");
	private readonly orgCancel = () => getLocatorByTestId("kilo-account-org-cancel");
	private readonly orgErrorMessage = () => getLocatorByTestId("kilo-account-org-error-message");
	private readonly orgRetry = () => getLocatorByTestId("kilo-account-org-retry");
	private readonly orgDismiss = () => getLocatorByTestId("kilo-account-org-dismiss");

	private readonly signInGate = () => getLocatorByTestId("kilo-auth-gate-signin");
	private readonly gateButton = () => getLocatorByTestId("kilo-auth-gate-sign-in-button");
	private readonly notebookSettings = () => getLocatorByTestId("notebook-settings");
	private readonly environmentsPage = () => getLocatorByTestId("environments-page");

	private readonly onboardingOverlay = () => getLocatorByTestId("onboarding-overlay");
	private readonly onboardingWelcome = () => getLocatorByTestId("onboarding-welcome");
	private readonly onboardingTerms = () => getLocatorByTestId("onboarding-accept-terms");
	private readonly onboardingGetStarted = () => getLocatorByTestId("onboarding-get-started");
	private readonly onboardingSignedIn = () => getLocatorByTestId("onboarding-signed-in");
	private readonly onboardingContinue = () => getLocatorByTestId("onboarding-continue");
	// The sign-in step renders the same controls as the Account panel's signed-out card.
	private readonly onboardingSignIn = () => getLocatorByTestId("kilo-account-login");
	private readonly onboardingReconnect = () => getLocatorByTestId("kilo-account-reconnect");
	private readonly onboardingSignOut = () => getLocatorByTestId("kilo-account-sign-out");
	private readonly onboardingSignOutRetry = () => getLocatorByTestId("kilo-account-signout-retry");

	// — Settings → Account ——————————————————————————————————————————————

	/** Opens Settings → Account and waits for the Kilo row to replace its skeleton. */
	async openAccountSection(): Promise<void> {
		await click(getLocatorByTestId("settings-section-account"));
		await expectElementToBeVisible(getLocatorByTestId("account-page"), {
			message: "Account settings should open",
		});
		await this.waitForAccountSettled();
	}

	/**
	 * The account action itself must have opened Settings → Account: this never
	 * clicks the settings section, so a gate, sidebar or panel action that only
	 * starts a sign-in without navigating fails here.
	 */
	async verifyAccountSectionVisible(): Promise<void> {
		await expectElementToBeVisible(getLocatorByTestId("account-page"), {
			message: "The account action should open Settings → Account",
		});
		await expectElementToBeVisible(this.kiloRow(), {
			message: "The account page should show the Kilo account row",
		});
		await this.waitForAccountSettled();
	}

	async waitForAccountSettled(): Promise<void> {
		await expectElementToBeVisible(this.settledKiloRow(), {
			message: "The Kilo account row should replace its loading skeleton",
			timeout: utsAuthTimeouts.accountSettledMs,
		});
	}

	/** Signed out and idle: the row stays collapsed and offers Sign in. */
	async verifySignedOutSummary(): Promise<void> {
		await expectElementToHaveAttribute(this.kiloRow(), "data-state", "summary", {
			message: "A signed-out Kilo account row should stay collapsed",
		});
		await expectElementToHaveText(this.kiloStatus(), utsAuthCopy.notSignedIn, {
			message: "A signed-out Kilo account row should say it is not signed in",
		});
		await expectElementToBeVisible(this.signInButton(), {
			message: "A signed-out Kilo account row should offer Sign in",
		});
		await expectElementToBeEnabled(this.signInButton(), "Sign in should be enabled");
		await expectElementToBeHidden(this.signOutButton(), {
			message: "A signed-out Kilo account row should not offer Sign out",
		});
		await this.verifyDevicePanelClosed();
	}

	/** The managed grant is inactive or Kilo refused it: only signing out recovers. */
	async verifyExpiredSignedOut(): Promise<void> {
		await expectElementToHaveText(this.kiloStatus(), utsAuthCopy.expired, {
			message: "An expired Kilo sign-in should say it expired or was revoked",
		});
		await expectElementToBeVisible(this.signOutButton(), {
			message: "An expired Kilo sign-in should offer Sign out",
		});
		await expectElementToBeHidden(this.signInButton(), {
			message: "An expired Kilo sign-in should not offer a plain Sign in",
		});
	}

	/** A pre-UTS sign-in is present: the row offers the managed reconnect. */
	async verifyReconnectOffered(): Promise<void> {
		await expectElementToBeVisible(this.reconnectButton(), {
			message: "A pre-UTS Kilo sign-in should offer Reconnect",
		});
		await expectElementToHaveText(this.reconnectButton(), "Reconnect", {
			message: "The reconnect control should be labelled Reconnect",
		});
		await expectElementToBeHidden(this.signInButton(), {
			message: "A pre-UTS Kilo sign-in should not offer a plain Sign in",
		});
	}

	/** Connected and expanded, with the account's email on the row. */
	async verifySignedIn(email: string): Promise<void> {
		await expectElementToHaveAttribute(this.kiloRow(), "data-state", "expanded", {
			message: "A signed-in Kilo account row should expand to its account details",
		});
		await expectElementToHaveText(this.kiloEmail(), utsAuthCopy.signedInAs(email), {
			message: `The Kilo account row should show the signed-in account (${email})`,
		});
		await expectElementToBeHidden(this.signInButton(), {
			message: "A signed-in Kilo account row should not offer Sign in",
		});
		await expectElementToBeHidden(this.reconnectButton(), {
			message: "A signed-in Kilo account row should not offer Reconnect",
		});
	}

	async clickSignIn(): Promise<void> {
		await click(this.signInButton());
	}

	async clickReconnect(): Promise<void> {
		await click(this.reconnectButton());
	}

	async clickSignOut(): Promise<void> {
		await click(this.signOutButton());
	}

	async clickSignOutRetry(): Promise<void> {
		await click(this.signOutRetry());
	}

	// — Device sign-in panel ——————————————————————————————————————————

	async verifyInitiating(): Promise<void> {
		await expectElementToHaveAttribute(this.devicePanel(), "data-state", "initiating", {
			message: "Starting the sign-in should show the contacting state",
		});
		await expectElementToContainText(this.devicePanel(), "Contacting Kilo…", {
			message: "The contacting state should say Kilo is being contacted",
		});
		await expectElementToBeVisible(
			this.deviceCancel(),
			"Cancel should be offered while initiating",
		);
	}

	/** The device code, the optional countdown, and every waiting action. */
	async verifyWaiting(code: string, options: { countdown?: boolean } = {}): Promise<void> {
		await expectElementToHaveAttribute(this.devicePanel(), "data-state", "waiting", {
			message: "The started sign-in should wait for browser approval",
		});
		await expectElementToHaveText(this.deviceCode(), code, {
			message: `The device panel should show the code ${code}`,
		});
		if (options.countdown === false) {
			await expectElementToBeHidden(this.countdown(), {
				message: "A sign-in without a deadline should not show a countdown",
			});
		} else {
			await expectElementToBeVisible(this.countdown(), {
				message: "A sign-in with a deadline should count it down",
			});
		}
		await expectElementToBeVisible(this.copyCode(), "The waiting panel should offer Copy code");
		await expectElementToBeVisible(this.copyLink(), "The waiting panel should offer Copy link");
		await expectElementToBeVisible(this.openBrowser(), {
			message: "The waiting panel should offer to open the browser again",
		});
		await expectElementToBeVisible(this.deviceCancel(), "The waiting panel should offer Cancel");
	}

	/** Browser loopback waiting state: no device code box, keeps link/open/cancel controls. */
	async verifyWaitingBrowser(): Promise<void> {
		await expectElementToHaveAttribute(this.devicePanel(), "data-state", "waiting", {
			message: "The started loopback sign-in should wait for browser approval",
		});
		await expectElementToBeHidden(this.deviceCode(), {
			message: "Browser loopback sign-in should not render a device confirmation code",
		});
		await expectElementToBeHidden(this.copyCode(), {
			message: "Browser loopback sign-in should not offer Copy code",
		});
		await expectElementToBeHidden(this.countdown(), {
			message: "Browser loopback sign-in without a deadline should not show a countdown",
		});
		await expectElementToBeVisible(this.copyLink(), "The waiting panel should offer Copy link");
		await expectElementToBeVisible(this.openBrowser(), {
			message: "The waiting panel should offer to open the browser again",
		});
		await expectElementToBeVisible(this.deviceCancel(), "The waiting panel should offer Cancel");
	}

	/** Seconds left on the device code, read from the panel's own countdown label. */
	async readCountdownSeconds(): Promise<number> {
		const label = await getAttribute(this.countdown(), "aria-label");
		const match = /^(\d+):(\d{2}) remaining$/.exec(label ?? "");
		if (!match) {
			throw new Error(`The device panel should show a mm:ss countdown; saw "${label}"`);
		}
		return Number(match[1]) * 60 + Number(match[2]);
	}

	/**
	 * The countdown's first displayed value. It must sit inside the CLI's own
	 * window, so a mount that restarted the full interval cannot pass.
	 */
	async readInitialCountdownSeconds(maxSeconds: number): Promise<number> {
		const initial = await this.readCountdownSeconds();
		if (initial <= 1 || initial > maxSeconds) {
			throw new Error(
				`The initial countdown should be within 2..${maxSeconds} seconds; it shows ${initial}`,
			);
		}
		return initial;
	}

	/** Waits until the countdown shows fewer seconds than `seconds`. */
	async waitForCountdownBelow(seconds: number): Promise<void> {
		await expect
			.poll(() => this.readCountdownSeconds(), {
				message: `The countdown should fall below ${seconds} seconds`,
				timeout: utsAuthTimeouts.uiMs,
			})
			.toBeLessThan(seconds);
	}

	/**
	 * A remounted panel keeps counting from the CLI's absolute deadline: it shows
	 * at least one second less than the first mount, never the full interval again.
	 */
	async verifyCountdownBelow(initial: number): Promise<void> {
		const remaining = await this.readCountdownSeconds();
		if (remaining > initial - 1) {
			throw new Error(
				`The remounted countdown should be below ${initial} seconds; it shows ${remaining}`,
			);
		}
	}

	async verifyConfirming(): Promise<void> {
		await expectElementToHaveAttribute(this.devicePanel(), "data-state", "confirming", {
			message: "A held managed reconnect should ask for confirmation",
		});
		await expectElementToContainText(this.devicePanel(), utsAuthCopy.confirmHeading, {
			message: "The confirmation panel should name what it confirms",
		});
		await expectElementToContainText(this.devicePanel(), utsAuthCopy.confirmAccount, {
			message: "The confirmation panel should name the verified Kilo account",
		});
		await expectElementToBeEnabled(this.confirmButton(), "Confirm account should be enabled");
		await expectElementToBeEnabled(this.deviceCancel(), "Cancel should be enabled");
	}

	/** A confirm request is in flight: both buttons stay disabled until it settles. */
	async verifySubmittingConfirmation(): Promise<void> {
		await expectElementToHaveText(this.confirmButton(), utsAuthCopy.confirmBusy, {
			message: "Confirm account should say it is confirming",
		});
		await expectElementToBeDisabled(
			this.confirmButton(),
			"Confirm account should stay disabled while confirming",
		);
		await expectElementToBeDisabled(
			this.deviceCancel(),
			"Cancel should stay disabled while confirming",
		);
	}

	async verifyConfirmError(message: string): Promise<void> {
		await expectElementToHaveText(this.confirmError(), message, {
			message: `The confirmation panel should report: ${message}`,
		});
		await expectElementToBeEnabled(this.confirmButton(), "Confirm account should re-enable");
		await expectElementToBeEnabled(this.deviceCancel(), "Cancel should re-enable");
	}

	async verifyFinishing(): Promise<void> {
		await expectElementToHaveAttribute(this.devicePanel(), "data-state", "finishing", {
			message: "An approved sign-in should finish connecting",
		});
		await expectElementToContainText(this.devicePanel(), "Finishing connection…", {
			message: "The finishing state should say the connection is finishing",
		});
	}

	async verifyDeviceError(message: string): Promise<void> {
		await expectElementToHaveAttribute(this.devicePanel(), "data-state", "error", {
			message: "A failed sign-in should show the device panel's error state",
		});
		await expectElementToHaveText(this.deviceError(), message, {
			message: `The sign-in should report: ${message}`,
		});
		await expectElementToBeVisible(this.deviceRetry(), "A failed sign-in should offer Try again");
		await expectElementToBeVisible(this.deviceCancel(), "A failed sign-in should offer Cancel");
	}

	async verifyDevicePanelClosed(): Promise<void> {
		await expectElementToBeHidden(this.devicePanel(), {
			message: "No device sign-in should stay on screen",
		});
	}

	async clickCancel(): Promise<void> {
		await click(this.deviceCancel());
	}

	async clickRetry(): Promise<void> {
		await click(this.deviceRetry());
	}

	async clickConfirm(): Promise<void> {
		await click(this.confirmButton());
	}

	async clickOpenBrowser(): Promise<void> {
		await click(this.openBrowser());
	}

	async clickCopyCode(): Promise<void> {
		await click(this.copyCode());
	}

	async clickCopyLink(): Promise<void> {
		await click(this.copyLink());
	}

	// — Signed-in account details ——————————————————————————————————————

	async verifyBalance(amount: string): Promise<void> {
		await expectElementToHaveText(this.balance(), amount, {
			message: `The account should show a balance of ${amount}`,
		});
	}

	async verifyNoPassSection(): Promise<void> {
		await expectElementToBeHidden(this.passBar(), {
			message: "An organization account should not show Kilo Pass",
		});
		await expectElementToBeHidden(this.passUpsell(), {
			message: "A connected account should not be offered a Kilo Pass upsell",
		});
	}

	async verifyNoOrganizationSwitcher(): Promise<void> {
		await expectElementToBeHidden(this.organizationControls(), {
			message: "The account panel should not offer an organization switcher",
		});
	}

	async clickRefreshBalance(): Promise<void> {
		await click(this.refreshBalance());
	}

	async clickTopUp(): Promise<void> {
		await click(this.topUp());
	}

	async clickDashboard(): Promise<void> {
		await click(this.dashboard());
	}

	/** Connected, but the profile read failed: retry and sign-out stay reachable. */
	async verifyProfileLoadError(): Promise<void> {
		await expectElementToHaveText(this.kiloStatus(), utsAuthCopy.profileUnavailable, {
			message: "A failed profile read should say the account is connected but unreadable",
		});
		await expectElementToBeVisible(this.profileError(), {
			message: "A failed profile read should show its error",
		});
		await expectElementToBeVisible(this.profileRetry(), {
			message: "A failed profile read should offer Try again",
		});
		await expectElementToBeVisible(this.signOutButton(), {
			message: "A failed profile read should keep Sign out reachable",
		});
		await expectElementToBeHidden(this.signInButton(), {
			message: "A failed profile read should not offer Sign in",
		});
	}

	async clickProfileRetry(): Promise<void> {
		await click(this.profileRetry());
	}

	// — Sign-out fence ——————————————————————————————————————————————————

	async verifySignOutFence(): Promise<void> {
		await expectElementToBeVisible(this.signOutBanner(), {
			message: "A sign-out that did not finish should show its retry notice",
		});
		await expectElementToHaveText(this.signOutMessage(), utsAuthCopy.signOutFence, {
			message: "The sign-out retry notice should name the durable fence",
		});
		await expectElementToBeVisible(this.signOutRetry(), {
			message: "A sign-out fence should offer Retry",
		});
		await expectElementToBeHidden(this.signInButton(), {
			message: "A sign-out fence should not offer a sign-in that cannot clear it",
		});
	}

	/** Signed out behind a durable fence: the row says so and offers only the retry. */
	async verifySignedOutBehindFence(): Promise<void> {
		await expectElementToHaveAttribute(this.kiloRow(), "data-state", "summary", {
			message: "A fenced sign-out should leave the Kilo account row collapsed",
		});
		await expectElementToHaveText(this.kiloStatus(), utsAuthCopy.notSignedIn, {
			message: "A fenced sign-out should report the account as signed out",
		});
		await this.verifySignOutFence();
	}

	async verifySignOutFenceCleared(): Promise<void> {
		await expectElementToBeHidden(this.signOutBanner(), {
			message: "Clearing the sign-out fence should drop its retry notice",
		});
		await expectElementToBeEnabled(this.signInButton(), "Sign in should come back");
	}

	async verifyProviderSignOutFence(): Promise<void> {
		await expectElementToBeVisible(this.gatewaySignOutBanner(), {
			message: "The Kilo Gateway card should show the sign-out retry notice",
		});
		await expectElementToHaveText(this.gatewaySignOutMessage(), utsAuthCopy.signOutFence, {
			message: "The Kilo Gateway card should name the durable sign-out fence",
		});
		await expectElementToBeVisible(this.gatewaySignOutRetry(), {
			message: "The Kilo Gateway card should offer Retry",
		});
		await expectElementToBeHidden(this.gatewayLogin(), {
			message: "The Kilo Gateway card should not offer Sign in during a sign-out fence",
		});
	}

	async clickGatewaySignOutRetry(): Promise<void> {
		await click(this.gatewaySignOutRetry());
	}

	// — Sidebar dock ——————————————————————————————————————————————————

	async verifySidebarSignedIn(name: string): Promise<void> {
		await expectElementToBeVisible(this.sidebarAccount(), {
			message: "The sidebar should show the signed-in Kilo account",
			timeout: utsAuthTimeouts.accountSettledMs,
		});
		await expectElementToContainText(this.sidebarAccount(), name, {
			message: `The sidebar account should show ${name}`,
		});
	}

	async verifySidebarSignInLabel(label: string): Promise<void> {
		await expectElementToBeVisible(this.sidebarSignIn(), {
			message: "The sidebar should offer the Kilo sign-in action",
			timeout: utsAuthTimeouts.accountSettledMs,
		});
		await expectElementToContainText(this.sidebarSignIn(), label, {
			message: `The sidebar action should be labelled ${label}`,
		});
	}

	async verifySidebarSignOutLabel(): Promise<void> {
		await expectElementToBeVisible(this.sidebarSignOut(), {
			message: "The sidebar should offer to sign out of Kilo",
		});
		await expectElementToContainText(this.sidebarSignOut(), "Sign out", {
			message: "The sidebar action should be labelled Sign out",
		});
	}

	/** A durable revocation fence: the sidebar's only account action is the retry. */
	async verifySidebarSignOutRetryLabel(): Promise<void> {
		await expectElementToBeVisible(this.sidebarSignOutRetry(), {
			message: "A fenced sign-out should offer its retry in the sidebar",
			timeout: utsAuthTimeouts.accountSettledMs,
		});
		await expectElementToContainText(this.sidebarSignOutRetry(), "Retry sign out", {
			message: "The sidebar action should be labelled Retry sign out",
		});
		await expectElementToBeHidden(this.sidebarSignIn(), {
			message: "A fenced sign-out should not offer Sign in in the sidebar",
		});
	}

	async verifySidebarSigningIn(): Promise<void> {
		await expectElementToBeVisible(this.sidebarSigningIn(), {
			message: "The sidebar should show the sign-in in progress",
		});
		await expectElementToContainText(this.sidebarSigningIn(), "Signing in…", {
			message: "The sidebar should say it is signing in",
		});
	}

	async verifySidebarProfileUnavailable(): Promise<void> {
		await expectElementToBeVisible(this.sidebarProfileError(), {
			message: "The sidebar should report the account as unavailable",
		});
		await expectElementToContainText(this.sidebarProfileError(), "Account unavailable", {
			message: "The sidebar should say the account is unavailable",
		});
	}

	async clickSidebarSignIn(): Promise<void> {
		await click(this.sidebarSignIn());
	}

	async clickSidebarSignOut(): Promise<void> {
		await click(this.sidebarSignOut());
	}

	async clickSidebarRetrySignOut(): Promise<void> {
		await click(this.sidebarSignOutRetry());
	}

	async openSidebarMenu(): Promise<void> {
		await click(this.sidebarAccount());
		await expectElementToBeVisible(this.sidebarSignOut(), {
			message: "The sidebar account menu should open",
		});
	}

	async verifySidebarMenu(name: string, email: string): Promise<void> {
		await expectElementToContainText(getLocator('[role="menu"]'), name, {
			message: `The account menu should name ${name}`,
		});
		await expectElementToContainText(getLocator('[role="menu"]'), email, {
			message: `The account menu should show ${email}`,
		});
		await expectElementToBeVisible(this.sidebarMenuSettings(), {
			message: "The account menu should link to Settings",
		});
		await expectElementToBeVisible(this.sidebarSignOut(), {
			message: "The account menu should offer Sign out",
		});
	}

	async clickSidebarMenuSignOut(): Promise<void> {
		await click(this.sidebarSignOut());
	}

	// — AI Providers: Kilo Gateway card ————————————————————————————————

	async openAiProvidersSection(): Promise<void> {
		await click(getLocatorByTestId("settings-section-ai-providers"));
		await expectElementToBeVisible(getLocatorByTestId("kilo-providers-page"), {
			message: "AI Providers settings should open",
		});
		await expectElementToBeHidden(getLocatorByTestId("kilo-providers-loading"), {
			message: "The provider catalog should finish loading",
			timeout: utsAuthTimeouts.catalogMs,
		});
		await expectElementToBeVisible(this.settledGatewayRow(), {
			message: "The Kilo Gateway card should finish reading the account",
			timeout: utsAuthTimeouts.accountSettledMs,
		});
	}

	async verifyGatewaySignedOut(): Promise<void> {
		await expectElementToHaveAttribute(this.gatewayRow(), "data-state", "summary", {
			message: "A signed-out Kilo Gateway card should stay collapsed",
		});
		await expectElementToBeVisible(this.gatewayLogin(), {
			message: "A signed-out Kilo Gateway card should offer Sign in",
		});
		await expectElementToBeHidden(this.gatewayLogout(), {
			message: "A signed-out Kilo Gateway card should not offer Sign out",
		});
	}

	async verifyGatewaySignedIn(email: string): Promise<void> {
		await expectElementToHaveAttribute(this.gatewayRow(), "data-state", "expanded", {
			message: "A signed-in Kilo Gateway card should expand to its account details",
		});
		await expectElementToHaveText(this.gatewayEmail(), email, {
			message: `The Kilo Gateway card should show ${email}`,
		});
		await expectElementToBeVisible(this.balance(), {
			message: "The Kilo Gateway card should show the account's balance",
		});
		await expectElementToBeHidden(this.gatewayLogin(), {
			message: "A signed-in Kilo Gateway card should not offer Sign in",
		});
	}

	/** An expired or inactive grant: the card offers only Sign out, never Sign in. */
	async verifyGatewayExpired(): Promise<void> {
		await expectElementToBeVisible(this.gatewayLogout(), {
			message: "An expired Kilo sign-in should offer Sign out on the Kilo Gateway card",
		});
		await expectElementToBeHidden(this.gatewayLogin(), {
			message: "An expired Kilo sign-in should not offer Sign in",
		});
	}

	async verifyGatewayReconnectOffered(): Promise<void> {
		await expectElementToBeVisible(this.gatewayReconnect(), {
			message: "A pre-UTS sign-in should offer Reconnect on the Kilo Gateway card",
		});
		await expectElementToBeHidden(this.gatewayLogin(), {
			message: "A pre-UTS sign-in should not offer a plain Sign in",
		});
	}

	async clickGatewayLogin(): Promise<void> {
		await click(this.gatewayLogin());
	}

	async clickGatewayReconnect(): Promise<void> {
		await click(this.gatewayReconnect());
	}

	async clickGatewayLogout(): Promise<void> {
		await click(this.gatewayLogout());
	}

	// — Sign-in gates: Notebooks and Conda Environments ————————————————

	async openNotebooksSection(): Promise<void> {
		await click(getLocatorByTestId("settings-section-notebooks"));
		await expectElementToBeVisible(this.signInGate(), {
			message: "A signed-out Notebooks section should show the Kilo sign-in gate",
			timeout: utsAuthTimeouts.accountSettledMs,
		});
	}

	async openEnvironmentsSection(): Promise<void> {
		await click(getLocatorByTestId("settings-section-environments"));
		await expectElementToBeVisible(this.signInGate(), {
			message: "A signed-out Conda Environments section should show the Kilo sign-in gate",
			timeout: utsAuthTimeouts.accountSettledMs,
		});
	}

	/** The gate names the feature that needs Kilo and offers the action that unblocks it. */
	async verifyGate(description: string, label: string): Promise<void> {
		await expectElementToContainText(this.signInGate(), description, {
			message: `The gate should say: ${description}`,
		});
		await expectElementToBeVisible(this.gateButton(), {
			message: "The gate should offer the action that unblocks it",
		});
		await expectElementToBeEnabled(this.gateButton(), "The gate's action should be enabled");
		await expectElementToHaveText(this.gateButton(), label, {
			message: `The gate's action should be labelled ${label}`,
		});
	}

	async clickGateButton(): Promise<void> {
		await click(this.gateButton());
	}

	/** A gated page mounts nothing of its own until the account is signed in. */
	async verifyEnvironmentsGated(): Promise<void> {
		await expectElementToBeHidden(this.environmentsPage(), {
			message: "Conda Environments must not mount its page while the gate shows",
		});
	}

	async openNotebooksUnlocked(): Promise<void> {
		await click(getLocatorByTestId("settings-section-notebooks"));
		await expectElementToBeVisible(this.notebookSettings(), {
			message: "Signing in should unlock the Notebooks settings",
			timeout: utsAuthTimeouts.accountSettledMs,
		});
		await expectElementToBeHidden(this.signInGate(), {
			message: "The sign-in gate should drop once Notebooks is unlocked",
		});
	}

	async verifyNotebooksGated(description: string): Promise<void> {
		await expectElementToBeHidden(this.notebookSettings(), {
			message: "Notebooks settings must stay unmounted while the gate shows",
		});
		await expectElementToContainText(this.signInGate(), description, {
			message: `The gate should say: ${description}`,
		});
	}

	// — First-run onboarding ——————————————————————————————————————————

	async verifyWelcomeStep(): Promise<void> {
		await expectElementToBeVisible(this.onboardingOverlay(), {
			message: "First-run onboarding should cover the fresh profile",
			timeout: utsAuthTimeouts.accountSettledMs,
		});
		await expectElementToBeVisible(this.onboardingWelcome(), {
			message: "Onboarding should open on the welcome step",
		});
		await expectElementToBeDisabled(
			this.onboardingGetStarted(),
			"Get started should stay disabled until the terms are accepted",
		);
	}

	/** Accepts the terms through the checkbox, which enables Get started. */
	async acceptWelcomeTerms(): Promise<void> {
		// A resumed profile already has them accepted; clicking again would uncheck.
		if ((await getAttribute(this.onboardingTerms(), "aria-checked")) !== "true") {
			await click(this.onboardingTerms());
		}
		await expectElementToBeEnabled(
			this.onboardingGetStarted(),
			"Accepting the terms should enable Get started",
		);
		await click(this.onboardingGetStarted());
		await expectElementToBeHidden(this.onboardingWelcome(), {
			message: "Accepting the terms should leave the welcome step",
			timeout: utsAuthTimeouts.accountSettledMs,
		});
	}

	/** Handles either start: a fresh welcome step, or a resumed sign-in step. */
	async advancePastWelcome(): Promise<void> {
		await expect
			.poll(
				async () =>
					(await isElementVisible(this.onboardingWelcome())) ||
					(await isElementVisible(this.onboardingSignIn())),
				{ message: "Onboarding should show the welcome or sign-in step" },
			)
			.toBe(true);
		if (await isElementVisible(this.onboardingWelcome())) await this.acceptWelcomeTerms();
	}

	async verifySignInWithKiloStep(): Promise<void> {
		await expectElementToBeVisible(this.onboardingSignIn(), {
			message: "The onboarding sign-in step should offer Sign in with Kilo",
			timeout: utsAuthTimeouts.accountSettledMs,
		});
		await expectElementToContainText(this.onboardingSignIn(), utsAuthCopy.signInWithKilo, {
			message: "The onboarding sign-in button should be labelled Sign in with Kilo",
		});
		await expectElementToBeHidden(this.onboardingSignedIn(), {
			message: "The sign-in step should not claim a signed-in account yet",
		});
	}

	async verifyOnboardingReconnectOffered(): Promise<void> {
		await expectElementToBeVisible(this.onboardingReconnect(), {
			message: "A pre-UTS sign-in should offer Reconnect on the sign-in step",
		});
		await expectElementToContainText(this.onboardingReconnect(), utsAuthCopy.reconnectKilo, {
			message: "The onboarding reconnect button should be labelled Reconnect Kilo",
		});
		await expectElementToBeHidden(this.onboardingSignIn(), {
			message: "A pre-UTS sign-in should not offer a plain Sign in with Kilo",
		});
	}

	async clickOnboardingSignIn(): Promise<void> {
		await click(this.onboardingSignIn());
	}

	async clickOnboardingReconnect(): Promise<void> {
		await click(this.onboardingReconnect());
	}

	async clickOnboardingContinue(): Promise<void> {
		await click(this.onboardingContinue());
	}

	async verifyOnboardingSignedIn(name: string, email: string): Promise<void> {
		await expectElementToBeVisible(this.onboardingSignedIn(), {
			message: "The sign-in step should show the connected account",
			timeout: utsAuthTimeouts.accountSettledMs,
		});
		await expectElementToContainText(this.onboardingSignedIn(), `Signed in as ${name}`, {
			message: `The sign-in step should say it is signed in as ${name}`,
		});
		await expectElementToContainText(this.onboardingSignedIn(), email, {
			message: `The sign-in step should show ${email}`,
		});
	}

	async verifyOnboardingExpired(): Promise<void> {
		await expectElementToBeVisible(this.onboardingOverlay(), {
			message: "Onboarding should still be open on the sign-in step",
		});
		await expectElementToContainText(
			this.onboardingOverlay(),
			utsAuthCopy.onboardingSignInExpired,
			{ message: "An expired sign-in should say it expired in onboarding" },
		);
		await expectElementToBeVisible(this.onboardingSignOut(), {
			message: "An expired sign-in should offer Sign out in onboarding",
		});
		await expectElementToBeHidden(this.onboardingSignIn(), {
			message: "An expired sign-in should not offer a plain Sign in with Kilo",
		});
	}

	async verifyOnboardingSignOutFence(): Promise<void> {
		await expectElementToContainText(this.onboardingOverlay(), utsAuthCopy.onboardingSignOutFence, {
			message: "A durable sign-out fence should say the sign-out needs finishing",
		});
		await expectElementToContainText(this.onboardingOverlay(), utsAuthCopy.signOutFence, {
			message: "The sign-out fence should show its retry notice",
		});
		await expectElementToBeVisible(this.onboardingSignOutRetry(), {
			message: "The sign-out fence should offer Retry sign out",
		});
	}

	async clickOnboardingSignOut(): Promise<void> {
		await click(this.onboardingSignOut());
	}

	async clickOnboardingSignOutRetry(): Promise<void> {
		await click(this.onboardingSignOutRetry());
	}

	// — Bundled Kilo CLI ——————————————————————————————————————————————

	/** The app's own connection to the bundled Kilo CLI it started. */
	private async serverConnection(): Promise<{
		readonly baseUrl: string;
		readonly username: string;
		readonly password: string;
		readonly version: string;
		readonly globalDirectory: string;
	}> {
		const value = await callDomainObject({
			domainId: "kilo.core/server",
			method: "connect",
			caller: "kilo.shell",
		});
		const read = (key: string): unknown =>
			typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined;
		const baseUrl = read("baseUrl");
		const username = read("username");
		const password = read("password");
		const version = read("version");
		const globalDirectory = read("globalDirectory");
		if (
			typeof baseUrl !== "string" ||
			typeof username !== "string" ||
			typeof password !== "string" ||
			typeof version !== "string" ||
			typeof globalDirectory !== "string"
		) {
			const shape =
				typeof value === "object" && value !== null
					? Object.entries(value)
							.map(([key, field]) => `${key}:${typeof field}`)
							.join(", ")
					: typeof value;
			throw new Error(
				`kilo.core/server connect should answer with a server connection; got ${shape}`,
			);
		}
		return { baseUrl, username, password, version, globalDirectory };
	}

	/**
	 * Proves the real bundled CLI answers the account read on the managed
	 * (UTS) wire: the server manager started the pinned binary, it answers its
	 * loopback auth-status route with HTTP 200 JSON behind its Basic
	 * credential, the pinned version is the one running, and the body carries
	 * a `uts` block reporting this fresh profile signed out. Run with the auth
	 * stub detached, so only the real CLI answers. The per-profile XDG and
	 * `KILO_TEST_HOME` launch env keep the CLI's account store isolated, so a
	 * signed-out answer is the only correct one here.
	 */
	async verifyRealCliAccountStatus(): Promise<void> {
		const connection = await this.serverConnection();
		const pinned = pinnedCliVersion();
		if (connection.version !== pinned) {
			throw new Error(
				`The running Kilo CLI should be the pinned ${pinned}; it reports ${connection.version}`,
			);
		}
		const credentials = Buffer.from(`${connection.username}:${connection.password}`).toString(
			"base64",
		);
		const authorization = `Basic ${credentials}`;
		const answer = await this.app.evaluate(
			async (_electron, options: { baseUrl: string; directory: string; authorization: string }) => {
				const url = new URL("/kilo/auth-status", options.baseUrl);
				url.searchParams.set("directory", options.directory);
				const response = await fetch(url, {
					headers: { Authorization: options.authorization },
				});
				return { status: response.status, text: await response.text() };
			},
			{
				baseUrl: connection.baseUrl,
				directory: connection.globalDirectory,
				authorization,
			},
		);
		if (answer.status !== 200) {
			throw new Error(
				`The bundled Kilo CLI should answer GET /kilo/auth-status with HTTP 200; got ${answer.status}: ${answer.text}`,
			);
		}
		let body: unknown;
		try {
			body = JSON.parse(answer.text);
		} catch {
			throw new Error(
				`The bundled Kilo CLI should answer GET /kilo/auth-status with JSON; got ${answer.text}`,
			);
		}
		if (typeof body !== "object" || body === null || Array.isArray(body)) {
			throw new Error(
				`The bundled Kilo CLI's account status should be a JSON object; got ${answer.text}`,
			);
		}
		const status = body as Record<string, unknown>;
		if (status.authenticated !== false) {
			throw new Error(
				`The pinned Kilo CLI should report the account as signed out; got ${answer.text}`,
			);
		}
		const uts = status.uts;
		if (typeof uts !== "object" || uts === null || Array.isArray(uts)) {
			throw new Error(`The pinned Kilo CLI should report a managed uts block; got ${answer.text}`);
		}
		if ((uts as Record<string, unknown>).state !== "signed_out") {
			throw new Error(
				`The pinned Kilo CLI should report the managed account as signed out; got ${answer.text}`,
			);
		}
	}

	// — OS hand-offs recorded in the main process ——————————————————————

	/** Waits until the account handed this exact URL to the OS browser. */
	async verifyOpenedUrl(url: string): Promise<void> {
		await expect
			.poll(() => this.openedUrls(), { message: `The app should open ${url}` })
			.toContain(url);
	}

	/** Waits until the app handed exactly these URLs to the OS browser, in order. */
	async verifyOpenedUrls(urls: readonly string[]): Promise<void> {
		await expect
			.poll(() => this.openedUrls(), { message: `The app should open ${urls.join(", ")}` })
			.toEqual([...urls]);
	}

	async verifyNoOpenedUrls(): Promise<void> {
		await expect
			.poll(() => this.openedUrls(), { message: "The app should not open an OS browser" })
			.toEqual([]);
	}

	async clearOpenedUrls(): Promise<void> {
		await this.clearBridgeList(UTS_BRIDGE_KEYS.openedUrls);
	}

	/** Waits until a Copy control put this exact text on the clipboard. */
	async verifyCopiedText(text: string): Promise<void> {
		await expect
			.poll(() => this.copiedTexts(), { message: `The app should copy ${text}` })
			.toContain(text);
	}

	async clearCopiedTexts(): Promise<void> {
		await this.clearBridgeList(UTS_BRIDGE_KEYS.copiedTexts);
	}

	private async openedUrls(): Promise<readonly string[]> {
		return this.readBridgeList(UTS_BRIDGE_KEYS.openedUrls);
	}

	private async copiedTexts(): Promise<readonly string[]> {
		return this.readBridgeList(UTS_BRIDGE_KEYS.copiedTexts);
	}

	private async readBridgeList(key: string): Promise<readonly string[]> {
		return this.app.evaluate((_electron, name) => {
			const values = (globalThis as unknown as Record<string, unknown>)[name];
			return Array.isArray(values) ? (values as string[]) : [];
		}, key);
	}

	// — Organization authorization and switching ————————————————————————

	async verifyOrgRequiredBanner(): Promise<void> {
		await expectElementToBeVisible(this.orgRequiredBanner(), {
			message: "Required organization banner should appear when personal access is disabled",
			timeout: utsAuthTimeouts.uiMs,
		});
	}

	async clickAuthorizeOrg(): Promise<void> {
		await click(this.orgAuthorizeButton());
	}

	async verifyOrgWaiting(code: string): Promise<void> {
		await expectElementToBeVisible(this.orgAuthPanel(), {
			message: "Organization authorization panel should be visible",
			timeout: utsAuthTimeouts.uiMs,
		});
		await expectElementToHaveAttribute(this.orgAuthPanel(), "data-state", "waiting", {
			message: "Organization authorization panel should be waiting",
		});
		await expectElementToHaveText(this.orgDeviceCode(), code, {
			message: `Organization device code should be ${code}`,
		});
	}

	async clickOrgCopyCode(): Promise<void> {
		await click(this.orgCopyCode());
	}

	async clickOrgCancel(): Promise<void> {
		await click(this.orgCancel());
	}

	async verifyOrgAuthIdle(): Promise<void> {
		await expectElementToBeHidden(this.orgAuthPanel(), {
			message: "Organization authorization panel should disappear once settled",
			timeout: utsAuthTimeouts.uiMs,
		});
	}

	async verifyOrgError(expectedText: string): Promise<void> {
		await expectElementToBeVisible(this.orgErrorMessage(), {
			message: "Organization switch error should be visible",
			timeout: utsAuthTimeouts.uiMs,
		});
		await expectElementToContainText(this.orgErrorMessage(), expectedText, {
			message: `Organization switch error should contain ${expectedText}`,
		});
	}

	async clickOrgRetry(): Promise<void> {
		await click(this.orgRetry());
	}

	async clickOrgDismiss(): Promise<void> {
		await click(this.orgDismiss());
	}

	async verifyOrgSelectorLabel(label: string): Promise<void> {
		await expectElementToBeVisible(this.orgSelect(), {
			message: "Organization selector should be visible",
			timeout: utsAuthTimeouts.uiMs,
		});
		await expectElementToContainText(this.orgSelect(), label, {
			message: `Organization selector should show ${label}`,
		});
	}

	async selectOrganizationOption(label: string): Promise<void> {
		await click(this.orgSelect());
		await click(getLocator(`[role="option"]:has-text("${label}")`));
	}

	async verifySidebarAuthorizingOrg(): Promise<void> {
		await expectElementToBeVisible(this.sidebarAuthorizingOrg(), {
			message: "Sidebar should indicate organization authorization is in progress",
			timeout: utsAuthTimeouts.uiMs,
		});
	}

	async verifySidebarOrgRequired(): Promise<void> {
		await expectElementToBeVisible(this.sidebarOrgRequired(), {
			message: "Sidebar should flag that organization authorization is required",
			timeout: utsAuthTimeouts.uiMs,
		});
	}

	private async clearBridgeList(key: string): Promise<void> {
		await this.app.evaluate((_electron, name) => {
			const scope = globalThis as unknown as Record<string, unknown>;
			if (Array.isArray(scope[name])) scope[name] = [];
		}, key);
	}
}
