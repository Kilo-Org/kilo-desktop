/** The Notebook pane kind kilo.notebook contributes. */
export const NOTEBOOK_KIND = "kilo.notebook/notebook";

/** The palette label the app shows for the open command's chord. */
export function notebookOpenShortcut(): string {
	return process.platform === "darwin" ? "⇧⌘J" : "Ctrl+Shift+J";
}

export const notebookData = {
	kind: NOTEBOOK_KIND,
	title: "Notebook",
	command: {
		key: "kilo.notebook/open",
		title: "Open notebook",
		shortcut: notebookOpenShortcut(),
	},
	frame: {
		title: "nteract notebook",
		allowPattern: /clipboard-read/,
		srcPattern: /^kilo-desktop(?:-dev)?:\/\/notebook[/?]/,
	},
	copyPath: {
		itemTestId: "pane-tab-menu-copy-path",
	},
	/** App-owned copy around the embedded notebook. */
	chrome: {
		settingsSection: { id: "notebooks", title: "Notebooks" },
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
		closeDialog: {
			testId: "chat-pane-close-dialog",
			save: "chat-pane-close-save",
			discard: "chat-pane-close-discard",
			cancel: "chat-pane-close-cancel",
			description: "Closing this tab will discard your unsaved changes.",
		},
		permissionCard: {
			card: "kilo-permission-card",
			notebook: "notebook-execute-notebook",
			cells: "notebook-execute-cells",
			code: "notebook-execute-code",
			reject: "kilo-permission-reject",
			once: "kilo-permission-once",
			always: "kilo-permission-always",
			pendingTitle: "Allow running notebook code?",
			detailTitle: "Execute notebook cells",
			codeSample: "print('notebook e2e')",
		},
	},
	/** The embedded nteract notebook, addressed by its accessible names. */
	frameUi: {
		addCodeCell: "Add code cell",
		addMarkdownCell: "Add markdown cell",
		runAllCells: "Run all cells",
		restartKernel: "Restart kernel",
		interruptKernel: "Interrupt kernel",
		startKernel: "Start kernel",
		/** The frame's kernel status: its accessible name is its text, e.g. "Kernel: idle". */
		kernelStatus: /^Kernel: /,
		idleKernelStatus: "Kernel: idle",
		/** A completed run leaves its count on the cell ("Last run 1"), which a restart clears. */
		lastRun: /^Last run 1$/,
		/** The editor frame names its whole page; the workspace Files pane names its own. */
		editorRegion: "Notebook editor",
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
	settings: "notebook-settings",
} as const;
