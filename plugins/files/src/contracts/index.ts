import { z } from "zod";

import { defineDomainObject, method, type PluginDefinitions } from "@kilo-desktop/kernel";

import {
	existingPathsInputSchema,
	fileGitStatusEntrySchema,
	fileInputSchema,
	fileLinkResolutionSchema,
	fileReadResultSchema,
	filesListResultSchema,
	fileWriteResultSchema,
	listInputSchema,
	openedFileSchema,
	openFileForgetSchema,
	openFileInputSchema,
	openFileReportSchema,
	openFileSchema,
	openFilesMovedSchema,
	renameInputSchema,
	renameResultSchema,
	writeInputSchema,
} from "./models";
import { ExternalEditors } from "./external-editors";

export * from "./external-editors";
export * from "./models";
export * from "./panes";

/**
 * kilo.files' public surface: the Files pane kind (`kilo.files/files`), an
 * opener for `kilo.work-sessions/file` objects, `@` file mentions, file links
 * in the agent's replies, the `open` agent tool, `external-editors` for the
 * code editors installed on this computer, and `files` — listing, reading
 * and saving files inside workspace folders, checked against
 * `kilo.work-sessions/workspaces` on every call.
 */
export const FILES_PLUGIN_ID = "kilo.files";

/** The agent tool that shows a file (origin's id, kept for its wire name `desktop_files_open`). */
export const OPEN_FILE_TOOL_ID = "open";

/** kilo.files' commands, by key (origin's ids, so saved keybindings keep working). */
export const FILES_COMMANDS = {
	open: "kilo.files/open",
} as const;

/** The telemetry events kilo.files declares (`kernel/telemetry-event` ids). */
export const FILES_TELEMETRY_EVENTS = {
	fileOpened: "file-opened",
	notebookOpened: "notebook-opened",
} as const;

/** The files and folders on disk inside workspace folders, read, written, renamed and trashed in main. */
export const Files = defineDomainObject({
	id: "kilo.files/files",
	home: "main",
	description: "The files and folders inside workspace folders, and what can be done with them.",
	state: z.object({}),
	methods: {
		/** Every path in the folder (folders end in `/`), sorted; capped. */
		list: method(listInputSchema, filesListResultSchema),
		/**
		 * The folder's files only, skipping gitignored paths (`node_modules`,
		 * `.venv`, …) and nested worktrees, sorted; capped. What `@` mentions offer.
		 */
		listFiles: method(listInputSchema, filesListResultSchema),
		/** Finds a file a link names: exactly, or by its path's ending. */
		resolveFileLink: method(fileInputSchema, fileLinkResolutionSchema),
		/** Which of the paths are files inside the folder. */
		existingPaths: method(existingPathsInputSchema, z.object({ paths: z.array(z.string()) })),
		/**
		 * The absolute path of an existing file or folder, symlinks resolved, for
		 * handing to another program; refused when it leads outside the folder.
		 */
		resolve: method(fileInputSchema, z.object({ path: z.string() })),
		read: method(fileInputSchema, fileReadResultSchema),
		/** Saves text over the revision the caller read, unless `force`. */
		write: method(writeInputSchema, fileWriteResultSchema),
		/** Version control status of the folder's files; null outside a repository root. */
		gitStatus: method(
			listInputSchema,
			z.object({ entries: z.array(fileGitStatusEntrySchema) }).nullable(),
		),
		/**
		 * Shows a file of a work session in it, through kilo.work-sessions'
		 * openers, optionally at a line and column. `path` is absolute or
		 * relative to the session's primary folder, and must be an existing
		 * file inside its folders.
		 */
		open: method(openFileInputSchema, openedFileSchema),
		/** Renames a file or folder inside its folder; refuses a name already taken. */
		rename: method(renameInputSchema, renameResultSchema),
		trash: method(fileInputSchema, z.object({ trashed: z.literal(true) })),
	},
});

/**
 * The documents Files panes show in every window, so a window can tell
 * which hold unsaved edits or are saving wherever they are shown, and
 * renames every window's open documents follow. Each window reports its own
 * panes (main records the reporting window); a window's entries go when it
 * closes or reloads, and an entry goes with its pane.
 */
export const OpenFiles = defineDomainObject({
	id: "kilo.files/open-files",
	home: "main",
	description: "The files Files panes show in every window, and whether they hold unsaved edits.",
	state: z.object({ files: z.array(openFileSchema) }),
	methods: {
		/** Records what one of the calling window's panes shows. */
		report: method(openFileReportSchema, z.undefined()),
		/** Drops one of the calling window's panes. */
		forget: method(openFileForgetSchema, z.undefined()),
		/** Drops every pane of the calling window (a window that just loaded). */
		reset: method(z.undefined(), z.undefined()),
		/** Announces a renamed entry (`moved`) before its panes change, for every window's documents to follow. */
		announceMove: method(openFilesMovedSchema, z.undefined()),
	},
	events: {
		moved: openFilesMovedSchema,
	},
});

export const FILES_DEFINITIONS: PluginDefinitions = {
	domainObjects: [Files, OpenFiles, ExternalEditors],
};
