import type { SessionMessageAssistantTool, SessionMessageInfo } from "@kilocode/client";
import { createContext, useContext } from "react";

/*
 * The stored v2 tool call behind a rendered call, for what kilo.chat's
 * tool-call shape leaves out: tool metadata (diffs, live shell output, the
 * subagent's session) and file content. The transcript provides the call it
 * renders (`ToolPartContext`); a renderer reads it by its call id.
 */

export interface ToolPart {
	readonly tool: SessionMessageAssistantTool;
	/** The model step (assistant message) the call is in. */
	readonly stepId: string;
}

export const ToolPartContext = createContext<ToolPart | undefined>(undefined);

/** The stored call with this id, when it is the one being rendered. */
export function useKiloTool(toolCallId: string): SessionMessageAssistantTool | undefined {
	const part = useContext(ToolPartContext);
	return part?.tool.id === toolCallId ? part.tool : undefined;
}

/** The model step the rendered call is in. */
export const useToolStepId = (): string | undefined => useContext(ToolPartContext)?.stepId;

/** The v2 tool call with this id (`toolCallId` = tool `id`) among a turn's steps. */
export const findKiloTool = (
	messages: readonly SessionMessageInfo[],
	toolCallId: string,
): SessionMessageAssistantTool | undefined => {
	for (const message of messages) {
		if (message.type !== "assistant") continue;
		for (const item of message.content) {
			if (item.type === "tool" && item.id === toolCallId) return item;
		}
	}
	return undefined;
};

/** The tool's metadata: live progress while running, its final metadata once settled. */
export const kiloToolMetadata = (
	tool: SessionMessageAssistantTool | undefined,
): Record<string, unknown> | undefined => {
	const metadata = (tool?.state as { metadata?: unknown } | undefined)?.metadata;
	return metadata && typeof metadata === "object" && !Array.isArray(metadata)
		? (metadata as Record<string, unknown>)
		: undefined;
};
