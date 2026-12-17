import {
	click,
	expectElementToBeHidden,
	expectElementToBeVisible,
	expectElementToHaveAttribute,
	expectPageToHaveTitle,
	focus,
	getLocatorByRole,
	getLocatorByTestId,
	pressLocatorKeyboard,
} from "@anaconda/playwright-utils";
import { getPage } from "@anaconda/playwright-utils/page-utils";
import { expect } from "@playwright/test";
import type { ElectronApplication } from "playwright";

import { verifyNamedChromeButton } from "../../utils/chrome-controls.js";

/** kilo.core reads the account through the Kilo server, whose cold start on CI can take over a minute. */
const SIDEBAR_ACCOUNT_TIMEOUT_MS = 120_000;

export class AppShellPage {
	private readonly sidebar = () => getLocatorByTestId("app-sidebar");
	private readonly railToggle = (title: string) =>
		getLocatorByRole("button", { name: title, exact: true });

	async verifyShellIsLoaded(): Promise<void> {
		await expectElementToBeVisible(this.sidebar(), "App shell sidebar should be visible on boot");
		await expectPageToHaveTitle(/^Kilo/, {
			message: "App shell should set the Kilo page title",
		});
	}

	/** Packaged e2e sets KILO_SKIP_ONBOARDING unless a spec opts in, so onboarding never covers a fresh profile. */
	async verifyOnboardingHidden(): Promise<void> {
		await expectElementToBeHidden(getLocatorByTestId("onboarding-overlay"), {
			message: "First-run onboarding should not cover the shell in packaged e2e profiles",
		});
	}

	async openSettings(): Promise<void> {
		await click(getLocatorByTestId("nav-settings"));
	}

	/** Opens Settings only when it is not already open (`nav-settings` toggles). */
	async openSettingsIfClosed(): Promise<void> {
		if (await getLocatorByTestId("settings-sidebar").isVisible()) return;
		await this.openSettings();
	}

	async verifyCustomProtocolBoot(): Promise<void> {
		// Use the utils page singleton (not barrel getURL/waitForFunction) — those named
		// exports resolve as non-functions under Playwright's CJS interop on CI.
		await getPage().waitForURL(/^kilo-desktop:\/\/app\/#\/$/);

		const hasKernelBridge = await getPage().evaluate(
			() => typeof (globalThis as { kernelBridge?: { request?: unknown } }).kernelBridge?.request,
		);
		if (hasKernelBridge !== "function") {
			throw new Error("Expected window.kernelBridge.request to be a function (preload bridge)");
		}

		const hasRequire = await getPage().evaluate(() => "require" in globalThis);
		if (hasRequire) {
			throw new Error("Expected renderer globalThis.require to be absent (contextIsolation)");
		}
	}

	async verifyAppearanceSettings(): Promise<void> {
		await expectElementToBeVisible(
			getLocatorByTestId("settings-close"),
			"Settings should open as a modal with a close control",
		);
		await expectElementToBeVisible(
			getLocatorByTestId("settings-page"),
			"Settings page should be visible",
		);
		await click(getLocatorByTestId("settings-section-appearance"));
		await expectElementToBeVisible(
			getLocatorByTestId("appearance-settings"),
			"Appearance settings should open from the settings rail",
		);
		await expectElementToBeVisible(
			getLocatorByTestId("appearance-theme"),
			"Appearance should offer a theme picker",
		);
	}

	async openAboutSettings(): Promise<void> {
		await click(getLocatorByTestId("settings-section-about"));
	}

	async openAccountSettings(): Promise<void> {
		await click(getLocatorByTestId("settings-section-account"));
	}

	/**
	 * On a page with nothing in the top bar (the New Session page), the bar
	 * collapses while the sidebar is docked and carries the traffic lights,
	 * and takes its full height back to clear the toggle once the sidebar
	 * collapses. Collapsed, it keeps the window-controls overlay's height
	 * (`env(titlebar-area-height)`, about 47px on Windows), so it is checked
	 * by its `data-collapsed` state rather than a height.
	 */
	async verifyEmptyTopBarShrinksWhileDocked(): Promise<void> {
		const topBar = getLocatorByTestId("shell-top-bar");
		await expect(
			topBar,
			"The empty top bar should collapse while the sidebar is docked",
		).toHaveAttribute("data-collapsed");
		await click(getLocatorByTestId("sidebar-nav-toggle"));
		await expectElementToHaveAttribute(
			getLocatorByTestId("sidebar-nav-toggle"),
			"aria-pressed",
			"false",
			{
				message: "The sidebar should collapse",
			},
		);
		await expect(
			topBar,
			"The top bar should open to clear the toggle while the sidebar is collapsed",
		).not.toHaveAttribute("data-collapsed");
		await expect
			.poll(async () => (await topBar.boundingBox())?.height ?? 0, {
				message: "The top bar should clear the toggle while the sidebar is collapsed",
			})
			.toBeGreaterThanOrEqual(40);
		await click(getLocatorByTestId("sidebar-nav-toggle"));
	}

	/** The account entry at the foot of the sidebar, once kilo.core has read the account. */
	async verifySidebarAccountSignedIn(): Promise<void> {
		await expectElementToBeVisible(getLocatorByTestId("sidebar-kilo-account"), {
			message: "The sidebar should show the signed-in Kilo account",
			timeout: SIDEBAR_ACCOUNT_TIMEOUT_MS,
		});
	}

	async leaveSettings(): Promise<void> {
		await click(getLocatorByTestId("settings-close"));
		await expectElementToBeHidden(getLocatorByTestId("settings-modal"), {
			message: "Closing Settings should dismiss the modal",
		});
	}

	async verifyChromeControls(names: readonly string[]): Promise<void> {
		for (const name of names) await verifyNamedChromeButton(name);
	}

	/** Toggles the right panel with the keyboard; the panel follows the toggle. */
	async toggleRightRailFromKeyboard(title: string, open: boolean): Promise<void> {
		const toggle = this.railToggle(title);
		await focus(toggle);
		await pressLocatorKeyboard(toggle, "Enter");
		await expect(toggle, `The "${title}" toggle should report pressed=${open}`).toHaveAttribute(
			"aria-pressed",
			String(open),
		);
		const panel = getLocatorByRole("complementary", { name: title, exact: true });
		if (open) await expectElementToBeVisible(panel, `The "${title}" panel should show`);
		else await expectElementToBeHidden(panel, `The "${title}" panel should hide`);
	}

	/**
	 * The OS draws the window's maximize/restore and close-window controls outside
	 * the DOM; assert the shared window still offers both instead of pressing them.
	 */
	async verifyWindowControlsEnabled(electronApp: ElectronApplication): Promise<void> {
		const [closable, maximizable] = await electronApp.evaluate(({ BrowserWindow }) => {
			const main = BrowserWindow.getAllWindows().find((window) => !window.isDestroyed());
			return [main?.isClosable() ?? false, main?.isMaximizable() ?? false];
		});
		expect(closable, "The window should offer its close-window control").toBe(true);
		expect(maximizable, "The window should offer its maximize/restore control").toBe(true);
	}
}
