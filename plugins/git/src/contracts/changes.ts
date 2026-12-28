import { z } from "zod";

import { defineDomainObject, method } from "@kilo-desktop/kernel";

/** Which changes the Changes pane shows: working tree vs HEAD, or committed branch diff vs base. */
export const diffModeSchema = z.enum(["uncommitted", "committed"]);
export type DiffMode = z.output<typeof diffModeSchema>;

/** The Changes pane kind: one per work session, showing its folders' uncommitted or committed changes. */
export const CHANGES_PANE_KIND = "kilo.git/changes";

/** Pane metadata an opener of the Changes pane may set. */
export const CHANGES_PANE_METADATA = {
	/** One of the work session's folders to show. */
	workspaceDirectory: "workspaceDirectory",
	/** Changed file (relative to that folder) to select and scroll to. */
	revealPath: "revealPath",
	/** Unique per open request, so opening again re-applies the folder and file. */
	revealRequest: "revealRequest",
} as const;

/** The Changes pane of each work session, opened from main for whoever asks. */
export const Changes = defineDomainObject({
	id: "kilo.git/changes",
	home: "main",
	description: "Shows a work session's Changes pane, on a folder or changed file.",
	state: z.object({}),
	methods: {
		/**
		 * Shows the work session's one Changes pane. `path`, a folder of the
		 * session or a file in one (absolute, or relative to the primary
		 * folder), picks the folder and reveals the file; without it the pane
		 * keeps the folder the person picked.
		 */
		open: method(
			z.object({
				workSessionId: z.string().min(1),
				path: z.string().min(1).max(32_768).optional(),
			}),
			z.object({
				paneId: z.string(),
				workspaceDirectory: z.string().optional(),
				relativePath: z.string().optional(),
			}),
		),
	},
});

/** The agent tool that shows the calling chat's Changes pane (origin's id, kept for its wire name). */
export const CHANGES_OPEN_TOOL_ID = "changes_open";

/** kilo.git's commands, by key. */
export const GIT_COMMANDS = {
	openChanges: "kilo.git/open-changes",
	commit: "kilo.git/commit",
	push: "kilo.git/push",
	createPullRequest: "kilo.git/create-pull-request",
} as const;

/** The telemetry events kilo.git declares (`kernel/telemetry-event` ids). */
export const GIT_TELEMETRY_EVENTS = {
	commitMessageGenerated: "commit-message-generated",
	pullRequestContentGenerated: "pull-request-content-generated",
} as const;
