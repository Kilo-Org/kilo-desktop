import { click, getLocatorByTestId, reloadPage } from "@anaconda/playwright-utils";
import { getPage } from "@anaconda/playwright-utils/page-utils";

import { notebookSettingsData } from "../../../testdata/shell/notebook/notebook-settings.js";
import { callDomainObject } from "../../../utils/kernel-bridge.js";
import { NotebookSettingsControls, type NotebookSetting } from "./notebook-settings-controls.js";

/**
 * The Notebooks settings page body (`kilo.notebook/notebooks`) in the packaged app,
 * plus the setup the persistence cases need. Opening Settings and its heading belong
 * to `SettingsPage`.
 */
export class NotebookSettingsPage {
	readonly #settings = new NotebookSettingsControls();

	/** Opens the Notebooks section from the Settings rail and waits for its page to render. */
	async open(): Promise<void> {
		await click(getLocatorByTestId(`settings-section-${notebookSettingsData.section.id}`));
		await this.#settings.verifyPageOpened();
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

	async setSetting(setting: NotebookSetting, checked: boolean): Promise<void> {
		await this.#settings.setSetting(setting, checked);
	}

	async verifySetting(setting: NotebookSetting, checked: boolean): Promise<void> {
		await this.#settings.verifySetting(setting, checked);
	}
}
