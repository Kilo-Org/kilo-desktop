import { test } from "../../fixtures/pages.js";

test.describe("Pages plugin @smoke", () => {
	test("boots kilo.pages as an active bundled plugin", async ({
		appShellPage,
		pagesDiagnosticsPage,
	}) => {
		await appShellPage.verifyShellIsLoaded();
		await appShellPage.openSettings();
		await pagesDiagnosticsPage.setDiagnosticsEnabled(true);
		try {
			await appShellPage.leaveSettings();
			await pagesDiagnosticsPage.openDiagnostics();
			await pagesDiagnosticsPage.verifyPagesPluginActive();
		} finally {
			await pagesDiagnosticsPage.closeDiagnosticsIfOpen();
			await appShellPage.openSettingsIfClosed();
			await pagesDiagnosticsPage.setDiagnosticsEnabled(false);
			await appShellPage.leaveSettings();
		}
	});
});
