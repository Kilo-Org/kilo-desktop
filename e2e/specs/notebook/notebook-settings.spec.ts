import { test } from "../../fixtures/notebook.js";
import { SettingsPage } from "../../pages/shell/settings-page.js";
import { notebookData } from "../../testdata/notebook/notebook.js";

const settingsPage = new SettingsPage();

// The two settings of the Notebooks page (`kilo.notebook/notebooks`).
test.describe("Notebook settings @packaged", () => {
	test.beforeEach(async ({ appShellPage }) => {
		await appShellPage.verifyShellIsLoaded();
		await appShellPage.openSettings();
	});

	test.afterEach(async ({ appShellPage }) => {
		await appShellPage.leaveSettings();
	});

	test("Verify the Notebooks page lists both switches with their copy and toggles", async ({
		notebookPage,
	}) => {
		await settingsPage.openSection(notebookData.chrome.settingsSection);
		await notebookPage.verifyNotebookSettings();
	});
});
