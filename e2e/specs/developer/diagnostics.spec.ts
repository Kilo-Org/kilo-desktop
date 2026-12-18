import { test } from "../../fixtures/developer.js";

test.describe("Diagnostics @smoke", () => {
	test("stays hidden until enabled in Settings → Developer, then shows kernel, plugins, flags and daemons in the right sidebar", async ({
		appShellPage,
		diagnosticsPage,
	}) => {
		await appShellPage.verifyShellIsLoaded();
		await diagnosticsPage.verifyIconHidden();

		await appShellPage.openSettings();
		await diagnosticsPage.setEnabledInSettings(true);
		try {
			await appShellPage.leaveSettings();
			await diagnosticsPage.open();
			await diagnosticsPage.verifyKernelShown();
			await diagnosticsPage.verifyPluginActive("kilo.core");
			await diagnosticsPage.verifyPluginActive("kilo.shell");
			await diagnosticsPage.verifyPluginActive("kilo.developer");
			await diagnosticsPage.openFlags();
			await diagnosticsPage.verifyFlagOrigin("developer", "override");
			await diagnosticsPage.openDaemons();
			await diagnosticsPage.verifyDaemonListed("kilo.core/server");
		} finally {
			await diagnosticsPage.closeIfOpen();
			await appShellPage.openSettingsIfClosed();
			await diagnosticsPage.setEnabledInSettings(false);
			await appShellPage.leaveSettings();
		}
		await diagnosticsPage.verifyIconHidden();
	});
});
