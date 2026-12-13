import { test } from "../../fixtures/pages.js";

test.describe("Pages plugin @smoke", () => {
	test("boots kilo.pages as an active bundled plugin", async ({
		appShellPage,
		pagesDiagnosticsPage,
	}) => {
		await appShellPage.verifyShellIsLoaded();
		await appShellPage.openSettings();
		try {
			await pagesDiagnosticsPage.openDiagnostics();
			await pagesDiagnosticsPage.verifyPagesPluginActive();
		} finally {
			await appShellPage.leaveSettings();
		}
	});
});
