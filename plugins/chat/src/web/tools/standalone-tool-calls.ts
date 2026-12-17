import type { PartState } from "@assistant-ui/react";

import type { ToolCallProps, ToolCallStatus } from "../../contracts";
import { getMcpRendererLocalName } from "./tool-categories";

/** A tool renderer's `isStandalone`: which of the tool's calls stand alone. */
export type StandaloneToolCall = (call: ToolCallProps) => boolean;

let standaloneCalls: ReadonlyMap<string, StandaloneToolCall> = new Map();
let mcpStandaloneCalls: ReadonlyMap<string, StandaloneToolCall> = new Map();
let exactRendererTools: ReadonlySet<string> = new Set();

/**
 * The window's per-call standalone questions by tool name (as Kilo calls the
 * tools) and by local MCP tool name, from `kilo.chat/tool-renderer`
 * implementations. Window-wide like the contributed categories, since the pure
 * grouping helpers read them.
 */
export function setStandaloneToolCalls(
	calls: ReadonlyMap<string, StandaloneToolCall>,
	mcpCalls: ReadonlyMap<string, StandaloneToolCall> = new Map(),
	exactTools: ReadonlySet<string> = new Set(),
): void {
	standaloneCalls = calls;
	mcpStandaloneCalls = mcpCalls;
	exactRendererTools = exactTools;
}

/**
 * Whether the tool's renderer keeps this call out of activity groups and the
 * turn's fold. A renderer whose question throws leaves the call where it
 * would be: one plugin's bug must not break the transcript's grouping.
 */
export function isStandaloneToolCallPart(part: PartState): boolean {
	if (part.type !== "tool-call") return false;
	const isStandalone = exactRendererTools.has(part.toolName)
		? standaloneCalls.get(part.toolName)
		: (() => {
				const exact = standaloneCalls.get(part.toolName);
				if (exact) return exact;
				const local = getMcpRendererLocalName(part.toolName);
				return local ? mcpStandaloneCalls.get(local) : undefined;
			})();
	if (!isStandalone) return false;
	try {
		return isStandalone({
			toolCallId: part.toolCallId,
			toolName: part.toolName,
			args: part.args,
			argsText: part.argsText,
			...(part.result === undefined ? {} : { result: part.result }),
			...(part.isError === undefined ? {} : { isError: part.isError }),
			status: part.status as ToolCallStatus,
		});
	} catch {
		return false;
	}
}
