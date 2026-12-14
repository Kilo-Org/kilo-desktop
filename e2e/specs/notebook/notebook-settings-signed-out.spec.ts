import { signedOutTest as test } from "../../fixtures/notebook.js";
import { SettingsPage } from "../../pages/shell/settings-page.js";
import { notebookData } from "../../testdata/notebook/notebook.js";

const settingsPage = new SettingsPage();

// Its own worker app, launched signed out: a worker option cannot be set inside a describe group.
test.describe("Notebook settings signed out @packaged", () => {
	test("Verify the Notebooks page asks a signed-out user to sign in", async ({
		appShellPage,
		notebookPage,
	}) => {
		await appShellPage.verifyShellIsLoaded();
		await appShellPage.openSettings();
		await settingsPage.openSection(notebookData.chrome.settingsSection);
		await notebookPage.verifyNotebookSettingsNeedsSignIn();
		await appShellPage.leaveSettings();
	});
});
