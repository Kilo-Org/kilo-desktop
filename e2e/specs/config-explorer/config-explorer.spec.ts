import { test } from "../../fixtures/config-explorer.js";

test.describe("Config Explorer @smoke", () => {
	test("stays hidden until enabled in Settings → Developer, then opens in the right sidebar", async ({
		appShellPage,
		configExplorerPage,
	}) => {
		await appShellPage.verifyShellIsLoaded();
		await configExplorerPage.verifyIconHidden();

		await appShellPage.openSettings();
		await configExplorerPage.setEnabledInSettings(true);
		try {
			await appShellPage.leaveSettings();
			await configExplorerPage.open();
			await configExplorerPage.verifyPrecedenceChipsAndDefaultTrace();
			await configExplorerPage.openConfigAndRawTabs();
		} finally {
			await configExplorerPage.closeIfOpen();
			await appShellPage.openSettingsIfClosed();
			await configExplorerPage.setEnabledInSettings(false);
			await appShellPage.leaveSettings();
		}
		await configExplorerPage.verifyIconHidden();
	});
});
