import { NotebookSettingsPage } from "../../../pages/shell/notebook/notebook-settings-page.js";
import { test as shellTest } from "../../shell.js";

export const test = shellTest.extend<{ notebookSettingsPage: NotebookSettingsPage }>({
	// The switches persist in main; keep this page's changes out of the shared profile.
	appIsolationKey: "notebook-settings",
	// oxlint-disable-next-line no-empty-pattern -- Playwright requires `{}` destructuring
	notebookSettingsPage: async ({}, use) => {
		await use(new NotebookSettingsPage());
	},
});

export const { expect } = test;
