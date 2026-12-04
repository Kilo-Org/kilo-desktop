import type {
	SessionMessageAssistant,
	SessionMessageAssistantTool,
	SessionMessageInfo,
} from "@kilocode/client";

import { isHtmlRenderToolName, readHtmlRenderArgs } from "../../contracts";
import { shouldExcludeToolCallFromActivityGroup } from "../plan/plan-projection";
import type { SessionInteractions } from "../runtime/store/types";
import {
	getToolCategory,
	getMcpServerFromToolName,
	isComposerProjectedTool,
	isDelegationTool,
	type ActivityKind,
} from "../tools/tool-categories";
import { isSignInRefusal } from "../tools/tool-sign-in";
import { CODE_MODE_TOOL_NAME, codeModeCallAskedAbout, expandCodeModeTool } from "./code-mode";
import { toolArgs } from "./tool-args";

/**
 * How the timeline reads Kilo v2 assistant content: which parts it shows,
 * what kind of row each becomes, and the facts rows carry about them (step
 * ids, pending permissions and questions), straight from the stored v2
 * messages.
 */

export type AssistantStep = SessionMessageAssistant;
export type AssistantContent = SessionMessageAssistant["content"][number];
export type AssistantTool = SessionMessageAssistantTool;

/**
 * Where a part lives: its step's message id, and its id within the step. v2
 * text and reasoning carry no id; content only ever appends, so a part's
 * position is stable and names it (`#<index>`). A tool call is named by its
 * call id. `index` is the part's position, for direct lookup.
 */
export interface PartRef {
	readonly messageID: string;
	readonly partID: string;
	readonly index: number;
	/** Position inside an expanded Code Mode `execute` tool's `metadata.toolCalls`. */
	readonly subIndex?: number | undefined;
}

export const partIdOf = (part: AssistantContent, index: number): string =>
	part.type === "tool" ? part.id : `#${index}`;

export const partRef = (
	messageID: string,
	part: AssistantContent,
	index: number,
	subIndex?: number,
): PartRef => ({
	messageID,
	partID: partIdOf(part, index),
	index,
	...(subIndex === undefined ? {} : { subIndex }),
});

export const partRefKey = (ref: PartRef): string => `${ref.messageID}:${ref.partID}`;

export const sameRef = (left: PartRef, right: PartRef): boolean =>
	left.messageID === right.messageID &&
	left.partID === right.partID &&
	left.index === right.index &&
	left.subIndex === right.subIndex;

/** The part a ref names, looked up in `messages` (with `messageIndex` when the caller has one). */
export function resolvePart(
	messages: readonly SessionMessageInfo[],
	ref: PartRef,
	messageIndex?: ReadonlyMap<string, number>,
): AssistantContent | undefined {
	const at = messageIndex?.get(ref.messageID);
	const message =
		at !== undefined ? messages[at] : messages.find((candidate) => candidate.id === ref.messageID);
	if (message?.type !== "assistant") return undefined;
	const part = message.content[ref.index];
	if (!part) return undefined;
	if (ref.subIndex !== undefined) {
		if (part.type !== "tool" || part.name !== CODE_MODE_TOOL_NAME) return undefined;
		const subPart = expandCodeModeTool(part)[ref.subIndex];
		return subPart && subPart.id === ref.partID ? subPart : undefined;
	}
	return partIdOf(part, ref.index) === ref.partID ? part : undefined;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/** Reasoning as shown: the provider's redaction markers and escaped newlines cleaned up. */
export const reasoningText = (text: string | undefined): string =>
	(text ?? "")
		.replaceAll("[REDACTED]", "")
		.replaceAll("\\r\\n", "\n")
		.replaceAll("\\n", "\n")
		.replaceAll("\\t", "\t")
		.trim();

/**
 * Whether a text or reasoning part shows anything. Rows depend on this alone,
 * never on the text, so streamed deltas rebuild no rows: only the first
 * visible character does.
 */
export const hasContent = (part: AssistantContent): boolean => {
	if (part.type === "text") return part.text.trim().length > 0;
	if (part.type === "reasoning") return reasoningText(part.text).length > 0;
	return true;
};

/** A tool's settled outcome as the sign-in check reads it. */
const toolOutcome = (tool: AssistantTool) => ({
	toolName: tool.name,
	isError: tool.state.status === "error",
	result: tool.state.status === "error" ? tool.state.error.message : undefined,
});

export const isToolRunning = (tool: AssistantTool): boolean =>
	tool.state.status === "streaming" || tool.state.status === "running";

/**
 * An `html_render` page: part of the answer, so a settled turn shows it below
 * its work fold instead of folding it away.
 */
export const isPageTool = (tool: AssistantTool): boolean => isHtmlRenderToolName(tool.name);

/** Whether a page call has a page to show; a failed one has none and stays an ordinary row. */
export const showsPage = (tool: AssistantTool): boolean =>
	tool.state.status === "completed" && readHtmlRenderArgs(toolArgs(tool)) !== undefined;

/** The images a completed tool call returned (its `file` content), shown below the work fold. */
export const hasToolImages = (tool: AssistantTool): boolean =>
	tool.state.status === "completed" &&
	tool.state.content.some(
		(item) => item.type === "file" && Boolean(item.uri) && item.mime.startsWith("image/"),
	);

export interface PartClassifierOptions {
	/** Calls the plan card stands in for; they stay out of activity groups. */
	readonly hiddenPlanCallIds?: ReadonlySet<string> | undefined;
	/**
	 * Tools the host renders standalone: a `kilo.chat/tool-renderer` marked
	 * standalone, a hostable MCP App. They stay actionable after the turn
	 * settles, so they never fold.
	 */
	readonly isStandaloneTool?: ((tool: AssistantTool) => boolean) | undefined;
}

/**
 * What a shown part becomes:
 * - `text`: assistant prose.
 * - `activity`: reasoning or a tool call, grouped by kind.
 * - `delegation`: a subagent call, sealed into its own group.
 * - `page`: an `html_render` call, shown in place while the turn runs and
 *   below the fold once it settles.
 * - `standalone`: a tool shown on its own row, never folded.
 */
export type PartRole =
	| { readonly type: "text" }
	| { readonly type: "activity"; readonly kind: ActivityKind }
	| { readonly type: "delegation" }
	| { readonly type: "page" }
	| { readonly type: "standalone" };

const TEXT: PartRole = Object.freeze({ type: "text" });
const DELEGATION: PartRole = Object.freeze({ type: "delegation" });
const PAGE: PartRole = Object.freeze({ type: "page" });
const STANDALONE: PartRole = Object.freeze({ type: "standalone" });
const THINKING: PartRole = Object.freeze({ type: "activity", kind: "thinking" });

const activityKindOfTool = (toolName: string): ActivityKind => {
	const category = getToolCategory(toolName);
	if (category) return category;
	const mcp = getMcpServerFromToolName(toolName);
	return mcp ? `mcp:${mcp}` : "tools";
};

const keepsOutsideActivity = (tool: AssistantTool, options: PartClassifierOptions): boolean =>
	isSignInRefusal(toolOutcome(tool)) ||
	Boolean(options.isStandaloneTool?.(tool)) ||
	shouldExcludeToolCallFromActivityGroup(
		{ toolName: tool.name, toolCallId: tool.id, args: toolArgs(tool) },
		options,
	);

/**
 * A part's role, or undefined for a part the transcript never shows: empty
 * text or reasoning, and calls the composer projects instead (the task
 * list). Hidden parts are dropped before grouping, so they never split or
 * bridge a group.
 */
export function classifyPart(
	part: AssistantContent,
	options: PartClassifierOptions = {},
): PartRole | undefined {
	if (!hasContent(part)) return undefined;
	if (part.type === "text") return TEXT;
	if (part.type === "reasoning") return THINKING;
	if (isComposerProjectedTool(part.name)) return undefined;
	if (isDelegationTool(part.name)) return DELEGATION;
	if (isPageTool(part)) return PAGE;
	if (keepsOutsideActivity(part, options)) return STANDALONE;
	return { type: "activity", kind: activityKindOfTool(part.name) };
}

/** The step ids of a run of messages: each v2 model step is its own assistant message. */
export const stepIdsOf = (messages: readonly SessionMessageInfo[]): ReadonlySet<string> =>
	new Set(messages.flatMap((message) => (message.type === "assistant" ? [message.id] : [])));

/** The tool call a question form belongs to (`metadata.tool.id`). */
export const questionCallId = (form: { readonly metadata?: unknown }): string | undefined => {
	const tool = isRecord(form.metadata) ? form.metadata.tool : undefined;
	return isRecord(tool) && typeof tool.id === "string" ? tool.id : undefined;
};

/**
 * Which tool calls a session's pending permissions and questions belong to,
 * by call id. A permission names its call (`source.id`) and the step that
 * asked (`source.messageID`); a question form names its call in metadata.
 */
export interface PendingOwnership {
	readonly permissions: ReadonlyMap<
		string,
		{ readonly stepId: string | undefined; readonly action: string }
	>;
	readonly questions: ReadonlySet<string>;
	/** Pending questions that name no call: the turn's last ask owns them. */
	readonly unownedQuestions: number;
}

const ownershipCache = new WeakMap<SessionInteractions, PendingOwnership>();

export function pendingOwnership(interactions: SessionInteractions): PendingOwnership {
	const cached = ownershipCache.get(interactions);
	if (cached) return cached;
	const permissions = new Map<string, { stepId: string | undefined; action: string }>();
	for (const request of Object.values(interactions.permissions.pending)) {
		const callId = request.source?.id;
		if (callId)
			permissions.set(callId, { stepId: request.source?.messageID, action: request.action });
	}
	const questions = new Set<string>();
	let unownedQuestions = 0;
	for (const form of Object.values(interactions.questions.pending)) {
		const callId = questionCallId(form);
		if (callId) questions.add(callId);
		else unownedQuestions += 1;
	}
	const ownership = { permissions, questions, unownedQuestions };
	ownershipCache.set(interactions, ownership);
	return ownership;
}

/** Whether a pending permission asks for this call, by a step among `stepIds` when it names one. */
export const ownsPermission = (
	ownership: PendingOwnership,
	callId: string,
	stepIds: ReadonlySet<string>,
	parentExecute?: AssistantTool,
): boolean => {
	const permission = ownership.permissions.get(parentExecute ? parentExecute.id : callId);
	if (permission === undefined || (permission.stepId && !stepIds.has(permission.stepId))) {
		return false;
	}
	if (!parentExecute) return true;
	return codeModeCallAskedAbout(parentExecute, permission.action, true) === callId;
};
