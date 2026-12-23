import { test } from "../../../fixtures/shell/notebook/notebook-settings.js";
import { notebookSettingsData } from "../../../testdata/shell/notebook/notebook-settings.js";

// Its own fresh profile: the defaults case must see what the packaged app initializes, not seeded values.
test.use({ appIsolationKey: "notebook-settings-defaults" });

test.describe("Notebook settings defaults @packaged", () => {
	test("Verify the Notebooks page shows both switches with their default values", async ({
		appShellPage,
		notebookSettingsPage,
	}) => {
		await appShellPage.verifyShellIsLoaded();
		await appShellPage.openSettings();
		await notebookSettingsPage.open();

		const { autoCreateEnvironment, trustNewNotebooks, defaults } = notebookSettingsData;
		await notebookSettingsPage.verifySetting(
			autoCreateEnvironment,
			defaults.autoCreateEnvironmentFile,
		);
		await notebookSettingsPage.verifySetting(trustNewNotebooks, defaults.trustNewNotebooks);
	});
});
