import type { FunctionComponent } from "react";

import type { ToolCallProps, ToolCallStatus } from "../../contracts";
import { reasoningText, type AssistantTool } from "../timeline/timeline-parts";
import { toolArgs } from "../timeline/tool-args";

export type { ToolCallProps };

/**
 * What kilo.chat's own renderers read of a call: kilo.chat's tool-call shape,
 * loose enough that a call's optional fields may be present but undefined.
 */
export interface ToolCallView extends Omit<ToolCallProps, "result" | "isError"> {
	readonly result?: unknown;
	readonly isError?: boolean | undefined;
}

/** One of kilo.chat's tool-call renderers. */
export type ToolCallComponent = FunctionComponent<ToolCallView>;

/** A tool's output as text (its text content joined), for renderers that read a string. */
export const toolContentText = (tool: AssistantTool): string | undefined => {
	const content = (tool.state as { content?: readonly { type: string; text?: string }[] }).content;
	if (!content) return undefined;
	return content
		.flatMap((item) => (item.type === "text" && item.text !== undefined ? [item.text] : []))
		.join("\n");
};

/** Where a call is, as renderers read it. */
export interface ToolCallContext {
	/** Its turn is the session's live one. */
	readonly live: boolean;
	/** A pending permission or question waits on it. */
	readonly waiting: boolean;
}

const RUNNING: ToolCallStatus = Object.freeze({ type: "running" });
const COMPLETE: ToolCallStatus = Object.freeze({ type: "complete" });
const WAITING: ToolCallStatus = Object.freeze({ type: "requires-action", reason: "tool-calls" });
const CANCELLED: ToolCallStatus = Object.freeze({ type: "incomplete", reason: "cancelled" });

/**
 * A call's status: settled from its state; unsettled, waiting on the person,
 * running while its turn is live, else stopped short (the turn ended
 * without it).
 */
export function toolCallStatus(tool: AssistantTool, context: ToolCallContext): ToolCallStatus {
	if (tool.state.status === "completed" || tool.state.status === "error") return COMPLETE;
	if (context.waiting) return WAITING;
	return context.live ? RUNNING : CANCELLED;
}

const propsCache = new WeakMap<AssistantTool, Map<string, ToolCallProps>>();

/**
 * A stored v2 tool call as kilo.chat hands it to renderers. Kept by identity
 * per stored call and context, so a renderer re-renders only when its call
 * changes.
 */
export function toolCallProps(tool: AssistantTool, context: ToolCallContext): ToolCallProps {
	const key = `${context.live ? 1 : 0}${context.waiting ? 1 : 0}`;
	let byContext = propsCache.get(tool);
	const cached = byContext?.get(key);
	if (cached) return cached;
	const args = toolArgs(tool);
	const props: ToolCallProps = {
		toolCallId: tool.id,
		toolName: tool.name,
		args,
		argsText: JSON.stringify(args),
		...(tool.state.status === "completed"
			? { result: toolContentText(tool) ?? "" }
			: tool.state.status === "error"
				? { result: tool.state.error.message, isError: true }
				: {}),
		status: toolCallStatus(tool, context),
	};
	if (!byContext) {
		byContext = new Map();
		propsCache.set(tool, byContext);
	}
	byContext.set(key, props);
	return props;
}

/** A reasoning part's text as shown (see `reasoningText`). */
export { reasoningText };
