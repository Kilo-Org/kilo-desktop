import {
	click,
	expect,
	expectElementToBeHidden,
	expectElementToBeVisible,
	expectElementToContainText,
	expectElementToHaveAttribute,
	expectElementToHaveText,
	fill,
	getLocatorByTestId,
	getPage,
	pressPageKeyboard,
} from "@anaconda/playwright-utils";

import { accountData } from "../../testdata/account.js";
import {
	SETTINGS_GROUPS,
	SETTINGS_SECTIONS,
	type SettingsSection,
} from "../../testdata/settings.js";

/** Settings teardown fails (rather than hanging the test) if Escape does not close it in this time. */
const SETTINGS_CLOSE_TIMEOUT_MS = 15_000;

export class SettingsPage {
	private readonly settingsIcon = () => getLocatorByTestId("nav-settings");
	private readonly sidebar = () => getLocatorByTestId("settings-sidebar");
	private readonly modal = () => getLocatorByTestId("settings-modal");
	private readonly closeButton = () => getLocatorByTestId("settings-close");
	private readonly search = () => getLocatorByTestId("settings-search");
	private readonly sectionNav = () => getLocatorByTestId("settings-section-nav");
	private readonly contentPane = () => getLocatorByTestId("settings-page");
	private readonly sectionGroup = (id: string) => getLocatorByTestId(`settings-group-${id}`);
	private readonly sectionEntry = (id: string) => getLocatorByTestId(`settings-section-${id}`);
	private readonly sectionHeading = () => getLocatorByTestId("settings-section-heading");
	private readonly sectionContent = (testId: string) => getLocatorByTestId(testId);
	private readonly signInGate = () => getLocatorByTestId("kilo-auth-gate-signin");
	private readonly signInButton = () => getLocatorByTestId("kilo-auth-gate-sign-in-button");

	async clickSettingsIcon(): Promise<void> {
		await click(this.settingsIcon());
	}

	async openSection(section: SettingsSection): Promise<void> {
		await click(this.sectionEntry(section.id));
	}

	async verifyLayout(): Promise<void> {
		await this.verifySidebar();
		await this.verifyContentPane();
		await this.verifySectionGroups();
		await this.verifySectionEntries();
	}

	async verifySidebar(): Promise<void> {
		await expectElementToBeVisible(this.sidebar(), "Settings should show its section rail");
		await expectElementToHaveAttribute(this.closeButton(), "aria-label", "Close settings", {
			message: "Settings should offer a close control",
		});
		await expectElementToHaveAttribute(this.search(), "placeholder", "Search settings", {
			message: "Sidebar should offer a settings search field",
		});
		await expectElementToBeVisible(this.sectionNav(), "Sidebar should list the settings sections");
	}

	async verifyContentPane(): Promise<void> {
		await expectElementToBeVisible(this.contentPane(), "Settings content pane should be visible");
	}

	async verifySectionGroups(): Promise<void> {
		for (const group of SETTINGS_GROUPS) {
			await expectElementToHaveText(this.sectionGroup(group.id), group.label, {
				message: `Sidebar should show the "${group.label}" settings group`,
			});
		}
	}

	async verifySectionEntries(): Promise<void> {
		for (const section of SETTINGS_SECTIONS) {
			await this.verifySectionListed(section);
		}
	}

	async verifySectionListed(
		section: SettingsSection,
		message = `Sidebar should list the "${section.title}" section`,
	): Promise<void> {
		await expectElementToHaveText(this.sectionEntry(section.id), section.title, { message });
	}

	async verifySectionOpened(section: SettingsSection): Promise<void> {
		await this.verifySectionActive(section);
		if (section.contentTestId) {
			await expectElementToBeVisible(
				this.sectionContent(section.contentTestId),
				`"${section.title}" should show its content once Kilo authentication resolves`,
			);
		}
		await this.verifySectionHeading(section);
	}

	async verifySectionOpenedSignedOut(section: SettingsSection): Promise<void> {
		await this.verifySectionActive(section);
		if (!section.signInGated) {
			await this.verifySectionHeading(section);
			await expectElementToBeHidden(
				this.signInButton(),
				`"${section.title}" should not ask a signed-out user to sign in`,
			);
			return;
		}
		await expectElementToContainText(
			this.signInGate(),
			`${section.title} requires a Kilo account. Sign in to continue.`,
			{
				message: `"${section.title}" should ask a signed-out user to sign in to Kilo`,
				timeout: accountData.settledTimeoutMs,
			},
		);
		await expectElementToBeVisible(
			this.signInButton(),
			`"${section.title}" should show a Sign in button for a signed-out user`,
		);
		await expectElementToBeHidden(
			this.sectionHeading(),
			`"${section.title}" content should stay hidden until the user signs in`,
		);
	}

	/**
	 * Returns the app to its main view when a test left Settings open. Closes via Escape rather
	 * than the header's close button: that button sits next to the section's portaled title/actions
	 * slots, which re-render (and re-create the button node) on the panel's query activity, so a
	 * click can race a detach. Escape reaches the dialog regardless of those re-renders.
	 */
	async returnToAppIfOpen(): Promise<void> {
		// `:not([data-closed])` excludes a modal already in its exit animation, so a retry's Escape
		// can never reach the main app and clear the session selection. It is re-evaluated on every
		// probe, so it never waits on a node that has detached.
		const openModal = this.modal().and(getPage().locator(":not([data-closed])"));
		await expect(async () => {
			if (!(await openModal.isVisible())) return;
			// A search with text swallows Escape (the sidebar clears it, and the layout cancels the
			// close), so clear it before the press.
			const search = this.search();
			if ((await search.inputValue()) !== "") {
				await fill(search, "");
			}
			await pressPageKeyboard("Escape");
			await expectElementToBeHidden(this.modal(), {
				message: "Escape should close Settings",
				timeout: 1_000,
			});
		}).toPass({ timeout: SETTINGS_CLOSE_TIMEOUT_MS });
	}

	private async verifySectionActive(section: SettingsSection): Promise<void> {
		await expectElementToHaveAttribute(this.sectionEntry(section.id), "aria-current", "page", {
			message: `"${section.title}" should be the active sidebar entry after selecting it`,
		});
	}

	private async verifySectionHeading(section: SettingsSection): Promise<void> {
		await expectElementToHaveText(this.sectionHeading(), section.title, {
			message: `"${section.title}" section should open with its page heading`,
		});
	}
}
