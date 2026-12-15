import { test } from "../../fixtures/notebook.js";
import { SettingsPage } from "../../pages/shell/settings-page.js";
import { notebookData } from "../../testdata/notebook/notebook.js";

const settingsPage = new SettingsPage();

// The Notebooks settings page (`kilo.notebook/notebooks`) and its two switches.
test.describe("Notebook settings @packaged", () => {
	test("Verify the Notebooks page lists both switches with their copy and toggles", async ({
		appShellPage,
		notebookPage,
	}) => {
		await appShellPage.verifyShellIsLoaded();
		await appShellPage.openSettings();
		await settingsPage.openSection(notebookData.settings.section);
		await notebookPage.verifyNotebookSettings();
		await appShellPage.leaveSettings();
		await appShellPage.verifyShellIsLoaded();
	});
});
