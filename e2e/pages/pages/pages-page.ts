import { DiagnosticsPage } from "../developer/diagnostics-page.js";

/** Verifies kilo.pages is active in the right-sidebar Diagnostics panel. */
export class PagesDiagnosticsPage {
	private readonly diagnostics = new DiagnosticsPage();

	async setDiagnosticsEnabled(enabled: boolean): Promise<void> {
		await this.diagnostics.setEnabledInSettings(enabled);
	}

	async openDiagnostics(): Promise<void> {
		await this.diagnostics.open();
	}

	async closeDiagnosticsIfOpen(): Promise<void> {
		await this.diagnostics.closeIfOpen();
	}

	async verifyPagesPluginActive(): Promise<void> {
		await this.diagnostics.verifyPluginActive("kilo.pages");
	}
}
