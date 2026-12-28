import { z } from "zod";

import { KernelError, type DomainObjectHandle } from "@kilo-desktop/kernel";
import {
	defineTool,
	type ToolCallContext,
	type ToolImplementation,
} from "@kilo-desktop/plugin-core/contracts";

import type { Notebooks } from "../contracts/index.js";

/**
 * Model-facing policy for the desktop notebook tools: their descriptions steer
 * the agent away from nteract MCP's create / show, which open the external
 * nteract app.
 */
const DESKTOP_NOTEBOOK_PANEL_POLICY =
	"Never create or show a notebook in the external nteract app. " +
	"Do not call notebooks_create_notebook, notebooks_show_notebook, or notebooks_open_notebook. " +
	"Always use these desktop notebook tools to open the notebook in the chat pane layout.";

const NO_CALLER_SESSION =
	"Notebook pane tools require an originating Kilo chat session and cannot use visual focus as ownership.";

type NotebooksHandle = DomainObjectHandle<typeof Notebooks>;

function callerWorkSession(context: ToolCallContext): string {
	if (!context.workSessionId) throw new KernelError("PERMISSION_DENIED", NO_CALLER_SESSION);
	return context.workSessionId;
}

const openFileInput = z.object({
	path: z.string().min(1).describe("Absolute path of the .ipynb file to open."),
});

/**
 * Origin's WebMCP notebook tools, in main (Kilo chats only): the `notebooks`
 * methods for the calling chat's work session. The ids they return are what
 * nteract's notebook tools take.
 */
export function notebookTools(
	notebooks: () => NotebooksHandle | null,
): Record<string, ToolImplementation> {
	const methods = () => {
		const handle = notebooks();
		if (!handle) throw new KernelError("UNAVAILABLE", "Notebooks are unavailable right now.");
		return handle.methods;
	};
	return {
		list_open: defineTool({
			description:
				"List notebooks open in the calling chat's pane layout. " +
				DESKTOP_NOTEBOOK_PANEL_POLICY +
				" Each notebook_id is the id to pass to notebooks_* cell, kernel, and save tools. " +
				"Call this to see which notebooks are already open before creating another, and to find " +
				"the notebook_id for notebooks_diagnose when the user reports a notebook or kernel error.",
			input: z.object({}),
			run: async (_input, context) => {
				const workSessionId = callerWorkSession(context);
				const open = await methods().list({ workSessionId });
				return {
					workSessionId,
					notebooks: open.map(({ notebookId, title, active }) => ({
						notebook_id: notebookId,
						title,
						active,
					})),
				};
			},
		}),
		open: defineTool({
			description:
				"Open a new notebook in the calling chat's pane layout and return its " +
				"notebook_id (a bare UUID). " +
				DESKTOP_NOTEBOOK_PANEL_POLICY +
				" Call this instead of notebooks_create_notebook or notebooks_show_notebook. " +
				"After it returns, use notebooks_* tools only for cells, kernel, and save — pass the " +
				"notebook_id unchanged. If connect fails immediately after open, retry with the same " +
				"notebook_id (the panel iframe may still be finishing its handshake).",
			input: z.object({}),
			run: async (_input, context) => {
				const workSessionId = callerWorkSession(context);
				const { notebookId, title } = await methods().open({ workSessionId });
				return { workSessionId, notebook_id: notebookId, title };
			},
		}),
		open_file: defineTool({
			description:
				"Open an existing .ipynb file in the calling chat's pane layout. " +
				DESKTOP_NOTEBOOK_PANEL_POLICY +
				" Pass an absolute file path. Returns the daemon notebook_id to use unchanged with " +
				"notebooks_* cell, kernel, and save tools. Reopening the same file focuses its existing tab.",
			input: openFileInput,
			run: async ({ path: notebookPath }, context) => {
				const workSessionId = callerWorkSession(context);
				const opened = await methods().openFile({ workSessionId, path: notebookPath });
				return {
					workSessionId,
					notebook_id: opened.notebookId,
					title: opened.title,
					path: opened.path ?? notebookPath,
				};
			},
		}),
	};
}
