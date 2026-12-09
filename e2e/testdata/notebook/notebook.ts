/** The Notebook pane kind kilo.notebook contributes. */
export const NOTEBOOK_KIND = "kilo.notebook/notebook";

/** The palette label the app shows for the open command's chord. */
export function notebookOpenShortcut(): string {
	return process.platform === "darwin" ? "⇧⌘J" : "Ctrl+Shift+J";
}

export const notebookData = {
	kind: NOTEBOOK_KIND,
	title: "Notebook",
	/** The pane kind's description, which the launcher tile shows as its tooltip. */
	launcherDescription: "Analyze data with interactive Python notebooks.",
	unavailableHint: "Sign in to Kilo to use embedded notebooks.",
	command: {
		key: "kilo.notebook/open",
		title: "Open notebook",
		shortcut: notebookOpenShortcut(),
	},
	frame: {
		title: "nteract notebook",
		allowPattern: /clipboard-read/,
		srcPattern: /^kilo-desktop(?:-dev)?:\/\/notebook\//,
	},
	copyPath: {
		itemTestId: "pane-tab-menu-copy-path",
	},
	states: {
		runtimeErrorTitle: "Could not start the notebook runtime",
	},
	workspace: {
		namePrefix: "kilo-e2e-notebook-",
		fileName: "analysis.ipynb",
		plainFileName: "notes.txt",
	},
} as const;

export const notebookLocators = {
	launcher: "workbench-launcher",
	sessionWorkbench: "session-workbench",
	addPane: "chat-pane-toolbar-add",
	arrangement: "chat-pane-arrangement",
	copyPath: "pane-tab-menu-copy-path",
	frame: "notebook-frame",
	view: "notebook-view",
	runtimeRetry: "notebook-runtime-retry",
	runtimeError: "notebook-runtime-error",
	fileOpenError: "notebook-file-open-error",
} as const;
