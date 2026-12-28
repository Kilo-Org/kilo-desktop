import { z } from "zod";

/**
 * `open_work_session` (`approval: "ask"`): the agent opens a new work session
 * in the calling chat's workspace, holding any panes a person could start one
 * with. It never starts an agent: kilo.chat's `start_agent` does that in the
 * work session this returns.
 */
export const OPEN_WORK_SESSION_TOOL_ID = "open_work_session";
/** Its `kilo.core/tool` contribution key. */
export const OPEN_WORK_SESSION_TOOL_KEY = "kilo.work-sessions/open_work_session";
/** The name Kilo knows it by. */
export const OPEN_WORK_SESSION_TOOL_NAME = "desktop_work_sessions_open_work_session";

const MAX_PANES = 6;

export const openWorkSessionIsolationSchema = z.enum(["local", "new-worktree"]);
export type OpenWorkSessionIsolation = z.output<typeof openWorkSessionIsolationSchema>;

export const openWorkSessionPaneSchema = z.union([
	z.strictObject({
		kind: z
			.string()
			.trim()
			.min(1)
			.max(200)
			.describe("A kind of tab: terminal, browser, files, notebook or agent (left blank)."),
	}),
	z.strictObject({
		url: z.string().trim().min(1).max(32_768).describe("Full http(s) URL to show in a browser."),
	}),
	z.strictObject({
		file: z
			.string()
			.trim()
			.min(1)
			.max(32_768)
			.describe("An existing file: relative to the primary workspace folder, or absolute."),
	}),
]);
export type OpenWorkSessionPane = z.output<typeof openWorkSessionPaneSchema>;

export const openWorkSessionInput = z.object({
	title: z.string().trim().min(1).max(200).optional().describe("Optional session title."),
	isolation: openWorkSessionIsolationSchema
		.optional()
		.describe(
			'"new-worktree" gives the session its own Git worktree and branch; "local" shares the workspace\'s own checkout. Defaults to "new-worktree" in a Git repository, else "local".',
		),
	baseBranch: z
		.string()
		.trim()
		.min(1)
		.max(500)
		.optional()
		.describe("Branch a new worktree starts from. Defaults to the repository's default branch."),
	panes: z
		.array(openWorkSessionPaneSchema)
		.max(MAX_PANES)
		.optional()
		.describe("Tabs to open in the session, the first one active. Omit for an empty session."),
	show: z
		.boolean()
		.optional()
		.describe(
			"Switch the user to the new session. Defaults to false; set it only when the user asks to go there.",
		),
});
export type OpenWorkSessionInput = z.output<typeof openWorkSessionInput>;

export const openWorkSessionResultSchema = z.object({
	workSessionId: z.string().min(1),
	title: z.string(),
	isolation: openWorkSessionIsolationSchema,
	directory: z.string().nullable(),
	branch: z.string().nullable(),
	panes: z.array(z.object({ paneId: z.string(), kind: z.string(), title: z.string() })),
	shown: z.boolean(),
});
export type OpenWorkSessionResult = z.output<typeof openWorkSessionResultSchema>;

function readField<TOutput>(schema: z.ZodType<TOutput>, value: unknown): TOutput | undefined {
	const parsed = schema.safeParse(value);
	return parsed.success ? parsed.data : undefined;
}

/**
 * Reads `open_work_session` arguments field by field for display, so one
 * malformed or still-streaming field doesn't blank an approval card.
 */
export function readOpenWorkSessionArgs(args: unknown): Partial<OpenWorkSessionInput> {
	const record = readField(z.record(z.string(), z.unknown()), args) ?? {};
	const { title, isolation, baseBranch, panes, show } = openWorkSessionInput.shape;
	return {
		title: readField(title, record.title),
		isolation: readField(isolation, record.isolation),
		baseBranch: readField(baseBranch, record.baseBranch),
		panes: Array.isArray(record.panes)
			? record.panes.flatMap((pane) => readField(openWorkSessionPaneSchema, pane) ?? [])
			: readField(panes, record.panes),
		show: readField(show, record.show),
	};
}

/** Reads an `open_work_session` result (an object or its JSON) for display. */
export function readOpenWorkSessionResult(result: unknown): OpenWorkSessionResult | undefined {
	if (typeof result !== "string") return readField(openWorkSessionResultSchema, result);
	try {
		return readField(openWorkSessionResultSchema, JSON.parse(result));
	} catch {
		return undefined;
	}
}
