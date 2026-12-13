import {
	click,
	expectElementToBeVisible,
	expectElementToContainText,
	getLocatorByTestId,
} from "@anaconda/playwright-utils";

/** Verifies kilo.pages is active in Settings → Developer → Diagnostics. */
export class PagesDiagnosticsPage {
	private readonly settingsSection = () => getLocatorByTestId("settings-section-diagnostics");
	private readonly panel = () => getLocatorByTestId("diagnostics-settings");
	private readonly pluginRow = () => getLocatorByTestId("diagnostics-plugin-kilo.pages");

	async openDiagnostics(): Promise<void> {
		await click(this.settingsSection());
		await expectElementToBeVisible(this.panel(), "Diagnostics should open from Settings");
	}

	async verifyPagesPluginActive(): Promise<void> {
		await expectElementToContainText(this.pluginRow(), "active", {
			message: "kilo.pages should be active in Diagnostics",
		});
	}
}
