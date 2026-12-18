import { test } from "../../fixtures/developer.js";

// The plugin activates and registers its conda bridge (started on first use);
// the settings page itself is covered by environments-settings.spec.ts.
test.describe("Conda environments @smoke", () => {
	test("activates and registers the conda bridge daemon", async ({
		appShellPage,
		diagnosticsPage,
	}) => {
		await appShellPage.verifyShellIsLoaded();
		await appShellPage.openSettings();
		await diagnosticsPage.setEnabledInSettings(true);
		try {
			await appShellPage.leaveSettings();
			await diagnosticsPage.open();
			await diagnosticsPage.verifyPluginActive("kilo.environments");
			await diagnosticsPage.openDaemons();
			await diagnosticsPage.verifyDaemonListed("kilo.environments/bridge");
		} finally {
			await diagnosticsPage.closeIfOpen();
			await appShellPage.openSettingsIfClosed();
			await diagnosticsPage.setEnabledInSettings(false);
			await appShellPage.leaveSettings();
		}
	});
});
