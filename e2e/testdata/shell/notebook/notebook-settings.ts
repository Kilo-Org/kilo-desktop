import { notebookData, notebookLocators } from "../../notebook/notebook.js";

/** The Notebooks settings page (`kilo.notebook/notebooks`) and its two switches. */
export const notebookSettingsData = {
	...notebookData.settings,
	domainId: "kilo.notebook/notebooks",
	contentTestId: notebookLocators.settings,
	/** `DEFAULT_NOTEBOOK_SETTINGS` in kilo.notebook's contracts. */
	defaults: {
		autoCreateEnvironmentFile: true,
		trustNewNotebooks: false,
	},
} as const;
