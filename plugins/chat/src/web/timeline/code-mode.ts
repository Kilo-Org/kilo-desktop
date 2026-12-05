import type { SessionMessageAssistantTool } from "@kilocode/client";

/**
 * Kilo's Code Mode: the model calls MCP tools from a script it runs in one
 * `execute` tool, and Kilo lists the calls the script made in the tool's
 * `metadata.toolCalls` (live while it runs, through `session.tool.progress`).
 * Each call carries its `namespace.tool` path, status and input; its result
 * stays inside the script.
 */

export const CODE_MODE_TOOL_NAME = "execute";

export type CodeModeCallStatus = "running" | "completed" | "error";

export interface CodeModeCall {
	/** The name Kilo offers the tool by outside Code Mode (`desktop_chat_html_render`). */
	readonly name: string;
	readonly status: CodeModeCallStatus;
	readonly input: Record<string, unknown>;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

const STATUSES: ReadonlySet<string> = new Set(["running", "completed", "error"]);

const SCRIPT_ENDED = "The script ended before this call finished.";

/**
 * A script call's tool name: an MCP tool's `server.tool` path as Kilo names
 * it outside Code Mode (`server_tool`), and a script's HTTP `fetch` as
 * Kilo's `webfetch`.
 */
export const codeModeToolName = (path: string): string => {
	if (path === "fetch") return "webfetch";
	const dot = path.indexOf(".");
	return dot > 0 ? `${path.slice(0, dot)}_${path.slice(dot + 1)}` : path;
};

/** The calls a Code Mode `execute` tool's script made, in order; empty for any other tool. */
export const codeModeCalls = (tool: SessionMessageAssistantTool): readonly CodeModeCall[] => {
	if (tool.name !== CODE_MODE_TOOL_NAME) return [];
	const metadata = (tool.state as { metadata?: unknown }).metadata;
	const calls = isRecord(metadata) ? metadata["toolCalls"] : undefined;
	if (!Array.isArray(calls)) return [];
	return calls.flatMap((call): CodeModeCall[] => {
		if (!isRecord(call) || typeof call["tool"] !== "string") return [];
		const status = call["status"];
		return [
			{
				name: codeModeToolName(call["tool"]),
				status:
					typeof status === "string" && STATUSES.has(status)
						? (status as CodeModeCallStatus)
						: "completed",
				input: isRecord(call["input"]) ? call["input"] : {},
			},
		];
	});
};

/** A script call's part id: the `execute` call's id and the call's place in the script. */
export const codeModeCallId = (executeId: string, index: number): string => `${executeId}#${index}`;

const toolContentText = (tool: SessionMessageAssistantTool): string | undefined => {
	if (tool.state.status !== "completed") return undefined;
	const texts = tool.state.content
		.filter((item): item is { type: "text"; text: string } => item.type === "text")
		.map((item) => item.text);
	return texts.length > 0 ? texts.join("\n") : undefined;
};

/** Why a Code Mode script failed: its error, or its output when it reported an error. */
const scriptFailure = (tool: SessionMessageAssistantTool): string | undefined => {
	if (tool.state.status === "error") return tool.state.error.message;
	const metadata = (tool.state as { metadata?: { error?: unknown } }).metadata;
	return metadata?.error === true ? (toolContentText(tool) ?? "") : undefined;
};

const projectCodeModeCall = (
	tool: SessionMessageAssistantTool,
	call: CodeModeCall,
	index: number,
): SessionMessageAssistantTool => {
	const scriptDone = tool.state.status === "completed" || tool.state.status === "error";
	let state: SessionMessageAssistantTool["state"];
	if (call.status === "completed") {
		state = {
			status: "completed",
			input: call.input as never,
			content: [{ type: "text", text: "" }],
			metadata: {},
		};
	} else if (call.status === "error") {
		state = {
			status: "error",
			input: call.input as never,
			error: { type: "tool", message: scriptFailure(tool) || "The call failed." },
		};
	} else if (scriptDone) {
		state = {
			status: "error",
			input: call.input as never,
			error: { type: "tool", message: SCRIPT_ENDED },
		};
	} else {
		state = {
			status: "running",
			input: call.input as never,
			metadata: {},
		};
	}
	return {
		type: "tool",
		id: codeModeCallId(tool.id, index),
		name: call.name,
		...(tool.executed === undefined ? {} : { executed: tool.executed }),
		state,
		time: tool.time,
	};
};

const expandedCache = new WeakMap<
	SessionMessageAssistantTool,
	readonly SessionMessageAssistantTool[]
>();

/**
 * Expands a Code Mode `execute` tool into the individual tool calls its script
 * made, so the transcript shows each tool by its own name and renderer. Cached
 * per tool object so `resolvePart` returns stable references across reads.
 * A script that called no tools returns `[]`, unless it failed: then the
 * `execute` tool itself is returned so the failure isn't silent.
 */
export function expandCodeModeTool(
	tool: SessionMessageAssistantTool,
): readonly SessionMessageAssistantTool[] {
	if (tool.name !== CODE_MODE_TOOL_NAME) return [tool];
	const cached = expandedCache.get(tool);
	if (cached) return cached;
	const calls = codeModeCalls(tool);
	const result =
		calls.length === 0
			? scriptFailure(tool) === undefined
				? []
				: [tool]
			: calls.map((call, index) => projectCodeModeCall(tool, call, index));
	expandedCache.set(tool, result);
	return result;
}

/** The script call id a pending permission request for the `execute` call is about. */
export function codeModeCallAskedAbout(
	tool: SessionMessageAssistantTool,
	action: string,
	pending: boolean,
): string | undefined {
	const calls = codeModeCalls(tool);
	if (calls.length === 0) return undefined;
	const matching = calls.flatMap((call, index) => (call.name === action ? [index] : []));
	let target: number | undefined;
	if (!pending) {
		target = matching.length === 1 ? matching[0] : undefined;
	} else {
		const running = calls.flatMap((call, index) => (call.status === "running" ? [index] : []));
		target =
			matching.filter((index) => calls[index]!.status === "running").at(-1) ??
			running.at(-1) ??
			matching.at(-1);
	}
	return target === undefined ? undefined : codeModeCallId(tool.id, target);
}
