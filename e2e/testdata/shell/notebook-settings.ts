/** The Notebooks settings page (`kilo.notebook/notebooks`) and its two switches. */
export const notebookSettingsData = {
	domainId: "kilo.notebook/notebooks",
	contentTestId: "notebook-settings",
	section: { id: "notebooks", title: "Notebooks" },
	/** `DEFAULT_NOTEBOOK_SETTINGS` in kilo.notebook's contracts. */
	defaults: {
		autoCreateEnvironmentFile: true,
		trustNewNotebooks: false,
	},
	autoCreateEnvironment: {
		id: "notebook-auto-create-environment",
		title: "Automatically create environment.yml",
		description: "Give new notebooks a shared conda environment in their workspace.",
	},
	trustNewNotebooks: {
		id: "notebook-trust-new-notebooks",
		title: "Trust new notebooks",
		description: "Skip the dependency approval prompt for new notebooks.",
	},
} as const;
