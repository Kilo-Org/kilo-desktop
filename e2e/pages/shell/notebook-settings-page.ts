import {
	click,
	expect,
	expectElementToBeVisible,
	expectElementToHaveAttribute,
	getAttribute,
	getLocatorByTestId,
	reloadPage,
} from "@anaconda/playwright-utils";
import { getPage } from "@anaconda/playwright-utils/page-utils";

import { accountData } from "../../testdata/account.js";
import { notebookSettingsData } from "../../testdata/shell/notebook-settings.js";
import { callDomainObject } from "../../utils/kernel-bridge.js";

/** One switch on the Notebooks settings page, as the page labels and describes it. */
interface NotebookSetting {
	readonly id: string;
	readonly title: string;
	readonly description: string;
}

/**
 * The Notebooks settings page body (`kilo.notebook/notebooks`) in the packaged app.
 * It sits behind kilo.core's sign-in gate, so its root renders only once the account
 * resolves. Opening Settings and its heading belong to `SettingsPage`.
 */
export class NotebookSettingsPage {
	private readonly settingsRoot = () => getLocatorByTestId(notebookSettingsData.contentTestId);
	private readonly settingsSwitch = (id: string) => getLocatorByTestId(id);

	/** Opens the Notebooks section from the Settings rail and waits for its page to render. */
	async open(): Promise<void> {
		await click(getLocatorByTestId(`settings-section-${notebookSettingsData.section.id}`));
		await this.verifyLoaded();
	}

	/** The Notebooks page has opened and authenticated: its root renders only after the sign-in gate. */
	async verifyLoaded(): Promise<void> {
		await expectElementToBeVisible(this.settingsRoot(), {
			message: "The Notebooks settings page should open",
			timeout: accountData.settledTimeoutMs,
		});
	}

	/**
	 * Resets the two settings to their defaults through main so each test starts
	 * from a known state. Setup only; the behaviour under test goes through the page.
	 */
	async resetToDefaults(): Promise<void> {
		await callDomainObject({
			domainId: notebookSettingsData.domainId,
			method: "updateSettings",
			input: notebookSettingsData.defaults,
		});
	}

	/** Reloads at home so the next open re-reads the settings main saved. */
	async reloadApp(): Promise<void> {
		await getPage().evaluate(() => {
			globalThis.location.hash = "#/";
		});
		await reloadPage();
	}

	/** Clicks a setting's switch only when it is not already `checked`, and waits for it to land. */
	async setSetting(setting: NotebookSetting, checked: boolean): Promise<void> {
		await expectElementToBeVisible(
			this.settingsSwitch(setting.id),
			`The page should offer "${setting.title}"`,
		);
		await this.#setSwitch(setting.id, checked, setting.title);
	}

	/** Checks a switch's copy and value as the settings state renders it. */
	async verifySetting(setting: NotebookSetting, checked: boolean): Promise<void> {
		await this.#verifySettingCopy(setting);
		await expectElementToHaveAttribute(
			this.settingsSwitch(setting.id),
			"aria-checked",
			String(checked),
			{
				message: `"${setting.title}" should be ${checked ? "on" : "off"}`,
			},
		);
	}

	async #verifySettingCopy(setting: NotebookSetting): Promise<void> {
		const toggle = this.settingsSwitch(setting.id);
		await expectElementToBeVisible(toggle, `The page should offer "${setting.title}"`);
		await expectElementToHaveAttribute(toggle, "aria-label", setting.title, {
			message: `"${setting.title}" should be labelled for assistive tech`,
		});
		await expectElementToBeVisible(
			this.settingsRoot().getByText(setting.description, { exact: true }),
			`The page should describe "${setting.title}"`,
		);
	}

	/** Clicks a switch only if it is not already in `checked`, and waits for it to land. */
	async #setSwitch(id: string, checked: boolean, title: string): Promise<void> {
		const toggle = this.settingsSwitch(id);
		if (((await getAttribute(toggle, "aria-checked")) === "true") !== checked) await click(toggle);
		await expect
			.poll(() => getAttribute(toggle, "aria-checked"), {
				message: `"${title}" should be ${checked ? "on" : "off"}`,
			})
			.toBe(String(checked));
	}
}
