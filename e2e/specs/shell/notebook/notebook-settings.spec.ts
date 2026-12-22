import { test } from "../../../fixtures/shell/notebook/notebook-settings.js";
import { SettingsPage } from "../../../pages/shell/settings-page.js";
import { notebookSettingsData } from "../../../testdata/shell/notebook/notebook-settings.js";

const settingsPage = new SettingsPage();

test.describe("Notebook settings toggles @packaged", () => {
	test.beforeEach(async ({ appShellPage, notebookSettingsPage }) => {
		await appShellPage.verifyShellIsLoaded();
		// The switches persist in main: reset them, then reload so each test starts from defaults.
		await notebookSettingsPage.resetToDefaults();
		await notebookSettingsPage.reloadApp();
		await appShellPage.verifyShellIsLoaded();
		await appShellPage.openSettings();
		await notebookSettingsPage.open();
	});

	test.afterEach(async ({ notebookSettingsPage }) => {
		await settingsPage.returnToAppIfOpen();
		await notebookSettingsPage.resetToDefaults().catch(() => undefined);
	});

	test("Verify the Notebooks page shows both switches with their default values", async ({
		notebookSettingsPage,
	}) => {
		const { autoCreateEnvironment, trustNewNotebooks, defaults } = notebookSettingsData;
		await notebookSettingsPage.verifySetting(
			autoCreateEnvironment,
			defaults.autoCreateEnvironmentFile,
		);
		await notebookSettingsPage.verifySetting(trustNewNotebooks, defaults.trustNewNotebooks);
	});

	test("Verify each Notebooks switch toggles independently and persists after reopening Settings", async ({
		appShellPage,
		notebookSettingsPage,
	}) => {
		const { autoCreateEnvironment, trustNewNotebooks, defaults } = notebookSettingsData;
		const trust = !defaults.trustNewNotebooks;
		const auto = !defaults.autoCreateEnvironmentFile;

		await notebookSettingsPage.setSetting(trustNewNotebooks, trust);
		await notebookSettingsPage.verifySetting(trustNewNotebooks, trust);
		await notebookSettingsPage.verifySetting(
			autoCreateEnvironment,
			defaults.autoCreateEnvironmentFile,
		);

		await appShellPage.leaveSettings();
		await appShellPage.openSettings();
		await notebookSettingsPage.open();
		await notebookSettingsPage.verifySetting(trustNewNotebooks, trust);
		await notebookSettingsPage.verifySetting(
			autoCreateEnvironment,
			defaults.autoCreateEnvironmentFile,
		);

		await notebookSettingsPage.setSetting(autoCreateEnvironment, auto);
		await notebookSettingsPage.verifySetting(autoCreateEnvironment, auto);
		await notebookSettingsPage.verifySetting(trustNewNotebooks, trust);

		await appShellPage.leaveSettings();
		await appShellPage.openSettings();
		await notebookSettingsPage.open();
		await notebookSettingsPage.verifySetting(autoCreateEnvironment, auto);
		await notebookSettingsPage.verifySetting(trustNewNotebooks, trust);
	});

	test("Verify Notebooks settings persist after the app reloads", async ({
		appShellPage,
		notebookSettingsPage,
	}) => {
		const { autoCreateEnvironment, trustNewNotebooks, defaults } = notebookSettingsData;
		const trust = !defaults.trustNewNotebooks;
		const auto = !defaults.autoCreateEnvironmentFile;

		await notebookSettingsPage.setSetting(trustNewNotebooks, trust);
		await notebookSettingsPage.setSetting(autoCreateEnvironment, auto);
		await notebookSettingsPage.verifySetting(trustNewNotebooks, trust);
		await notebookSettingsPage.verifySetting(autoCreateEnvironment, auto);

		await appShellPage.leaveSettings();
		await notebookSettingsPage.reloadApp();
		await appShellPage.verifyShellIsLoaded();
		await appShellPage.openSettings();
		await notebookSettingsPage.open();
		await notebookSettingsPage.verifySetting(trustNewNotebooks, trust);
		await notebookSettingsPage.verifySetting(autoCreateEnvironment, auto);
	});
});
