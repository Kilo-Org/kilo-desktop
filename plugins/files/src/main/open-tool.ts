import { z } from "zod";

import type { PluginSdk } from "@kilo-desktop/kernel";
import { defineTool, Tool, type ToolCallContext } from "@kilo-desktop/plugin-core/contracts";

import { OPEN_FILE_TOOL_ID, OpenFiles } from "../contracts";

const NO_CALLER_SESSION =
	"Opening files requires an originating Kilo chat session; visual focus is never used to pick the chat.";
const FILES_UNAVAILABLE = "Files are unavailable right now.";

const openFileInput = z.object({
	path: z
		.string()
		.min(1)
		.max(32_768)
		.describe("Absolute path, or a path relative to the chat's primary workspace folder."),
	line: z.number().int().positive().optional().describe("1-based line to reveal."),
	column: z.number().int().positive().optional().describe("1-based column to reveal."),
});

/**
 * `open` (`desktop_files_open`): `open-files.open` for the calling chat's work
 * session, which comes from trusted caller context, never visual focus.
 */
export function implementOpenTool(sdk: PluginSdk): void {
	sdk.extensions.implement(
		Tool,
		OPEN_FILE_TOOL_ID,
		defineTool({
			description:
				"Show the user a file in the Files pane of the calling chat's pane layout, optionally " +
				"revealing a line and column. Only files inside the chat's workspace folders can be " +
				"opened. Reopening a file that is already open focuses its tab. This displays the file " +
				"to the user; it does not return the file's contents.",
			input: openFileInput,
			run: async ({ path, line, column }, context: ToolCallContext) => {
				const { workSessionId } = context;
				if (!workSessionId) throw new Error(NO_CALLER_SESSION);
				const openFiles = sdk.domainObjects.get(OpenFiles);
				if (!openFiles) throw new Error(FILES_UNAVAILABLE);
				const { paneId, workspaceDirectory, relativePath } = await openFiles.methods.open({
					workSessionId,
					path,
					line,
					column,
				});
				return {
					workSessionId,
					paneId,
					workspaceDirectory,
					relativePath,
					...(line === undefined ? {} : { line }),
					...(column === undefined ? {} : { column }),
				};
			},
		}),
	);
}
