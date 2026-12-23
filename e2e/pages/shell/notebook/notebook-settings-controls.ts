import {
	click,
	expect,
	expectElementToBeVisible,
	expectElementToHaveAttribute,
	getAttribute,
	getLocatorByTestId,
} from "@anaconda/playwright-utils";

import { accountData } from "../../../testdata/account.js";
import { notebookSettingsData } from "../../../testdata/shell/notebook/notebook-settings.js";

/** One switch on the Notebooks settings page, as the page labels and describes it. */
export interface NotebookSetting {
	readonly id: string;
	readonly title: string;
	readonly description: string;
}

/** The Notebooks settings switches shared by the notebook pane page and the settings page. */
export class NotebookSettingsControls {
	private readonly settingsRoot = () => getLocatorByTestId(notebookSettingsData.contentTestId);
	private readonly settingsSwitch = (id: string) => getLocatorByTestId(id);

	async verifyPageOpened(): Promise<void> {
		await expectElementToBeVisible(this.settingsRoot(), {
			message: "The Notebooks settings page should open",
			timeout: accountData.settledTimeoutMs,
		});
	}

	async verifySettingCopy(setting: NotebookSetting): Promise<void> {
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

	async readSetting(setting: NotebookSetting): Promise<string> {
		const toggle = this.settingsSwitch(setting.id);
		await expectElementToBeVisible(toggle, {
			message: `The page should offer "${setting.title}"`,
			timeout: accountData.settledTimeoutMs,
		});
		return (await getAttribute(toggle, "aria-checked")) ?? "";
	}

	async verifySetting(setting: NotebookSetting, checked: boolean): Promise<void> {
		const toggle = this.settingsSwitch(setting.id);
		await expectElementToBeVisible(toggle, `The page should offer "${setting.title}"`);
		await expectElementToHaveAttribute(toggle, "aria-checked", String(checked), {
			message: `"${setting.title}" should be ${checked ? "on" : "off"}`,
		});
	}

	/** Clicks a switch only if it is not already in `checked`, and waits for it to land. */
	async setSetting(setting: NotebookSetting, checked: boolean): Promise<void> {
		const toggle = this.settingsSwitch(setting.id);
		await expectElementToBeVisible(toggle, `The page should offer "${setting.title}"`);
		if (((await getAttribute(toggle, "aria-checked")) === "true") !== checked) await click(toggle);
		await expect
			.poll(() => getAttribute(toggle, "aria-checked"), {
				message: `"${setting.title}" should be ${checked ? "on" : "off"}`,
			})
			.toBe(String(checked));
	}

	/** Best-effort restore: the page may be gone, and a failure here must not mask the original one. */
	async restoreSetting(setting: NotebookSetting, original: string | undefined): Promise<void> {
		await this.setSetting(setting, original === "true").catch(() => undefined);
	}
}
