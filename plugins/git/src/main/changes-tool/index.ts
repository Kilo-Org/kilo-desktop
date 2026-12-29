import { z } from "zod";

import type { PluginSdk } from "@kilo-desktop/kernel";
import { defineTool, Tool, type ToolCallContext } from "@kilo-desktop/plugin-core/contracts";

import { Changes, CHANGES_OPEN_TOOL_ID } from "../../contracts";

const NO_CALLER_SESSION =
	"Opening Changes requires an originating Kilo chat session; visual focus is never used to pick the chat.";
const CHANGES_UNAVAILABLE = "Changes are unavailable right now.";

const openChangesInput = z.object({
	path: z
		.string()
		.min(1)
		.max(32_768)
		.optional()
		.describe(
			"Changed file or workspace folder to show: absolute, or relative to the chat's primary workspace folder.",
		),
});

/**
 * `changes_open`: points the user at the agent's uncommitted work through
 * `kilo.git/changes`, in the calling chat's work session, which comes from
 * trusted caller context, never visual focus.
 */
export function activateChangesTool(sdk: PluginSdk): void {
	sdk.extensions.implement(
		Tool,
		CHANGES_OPEN_TOOL_ID,
		defineTool({
			description:
				"Show the user the uncommitted changes (working tree vs HEAD) of the calling chat's " +
				"workspace in its Changes pane — e.g. to have them review what you changed. Pass `path` " +
				"to show a specific workspace folder, or a changed file to select and scroll to; a file " +
				"with no changes simply opens the list. The chat's existing Changes tab is reused.",
			input: openChangesInput,
			run: async ({ path }, context: ToolCallContext) => {
				const { workSessionId } = context;
				if (!workSessionId) throw new Error(NO_CALLER_SESSION);
				const changes = sdk.domainObjects.get(Changes);
				if (!changes) throw new Error(CHANGES_UNAVAILABLE);
				return { workSessionId, ...(await changes.methods.open({ workSessionId, path })) };
			},
		}),
	);
}
