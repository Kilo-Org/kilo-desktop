import type { SessionMessageAssistantTool, SessionMessageInfo } from "@kilocode/client";

import { childSessionIdOf } from "../runtime/store/chat-store";
import { walkSessionTree, type SessionTree } from "../runtime/store/session-tree";
import type { ChatSession, LoadState } from "../runtime/store/types";
import { toolArgs } from "../timeline/tool-args";

const normalizedText = (value: unknown) =>
	typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";

/** The delegation's description (or prompt) as the parent's `subagent` call phrased it. */
export function subagentTaskTitle(tool: SessionMessageAssistantTool): string | undefined {
	const input = toolArgs(tool);
	return normalizedText(input.description) || normalizedText(input.prompt) || undefined;
}

/** The agent a `subagent` call delegated to (`input.agent`). */
export function subagentAgent(tool: SessionMessageAssistantTool): string {
	return normalizedText(toolArgs(tool).agent);
}

export type SubagentCall = {
	readonly tool: SessionMessageAssistantTool;
	readonly childSessionId: string;
};

/** The `subagent` calls among `messages` that started a child session, in transcript order. */
export function* subagentCalls(messages: readonly SessionMessageInfo[]): Generator<SubagentCall> {
	for (const message of messages) {
		if (message.type !== "assistant") continue;
		for (const item of message.content) {
			if (item.type !== "tool") continue;
			const childSessionId = childSessionIdOf(item);
			if (childSessionId) yield { tool: item, childSessionId };
		}
	}
}

/** The `subagent` call among `messages` that runs `childSessionId`. */
export function subagentCallForChild(
	messages: readonly SessionMessageInfo[],
	childSessionId: string,
): SessionMessageAssistantTool | undefined {
	for (const call of subagentCalls(messages)) {
		if (call.childSessionId === childSessionId) return call.tool;
	}
	return undefined;
}

/**
 * Whether a pending permission is one a person will see. Auto-approve answers
 * some requests moments after they arrive; those must not read as "waiting".
 */
export type IsVisiblePermission = (permissionId: string) => boolean;

const everyPermissionVisible: IsVisiblePermission = () => true;

const hasOwnPendingInteractions = (
	{ interactions }: ChatSession,
	isVisiblePermission: IsVisiblePermission,
) =>
	Object.values(interactions.permissions.pending).some((request) =>
		isVisiblePermission(request.id),
	) || Object.keys(interactions.questions.pending).length > 0;

/** True when the session or any subagent below it is waiting on a permission or question. */
export function sessionTreeHasPendingInteractions(
	root: SessionTree,
	isVisiblePermission: IsVisiblePermission = everyPermissionVisible,
): boolean {
	for (const { tree } of walkSessionTree(root)) {
		if (hasOwnPendingInteractions(tree.session, isVisiblePermission)) return true;
	}
	return false;
}

export type SubagentTranscriptState = "loading" | "unavailable" | "ready";

/**
 * Whether a subagent pane can show its child: the child must load, and the
 * delegating chat (when known) must have a `subagent` call running it.
 * `parent` is undefined when no delegating chat is known.
 */
export function subagentTranscriptState({
	child,
	parent,
	delegated,
}: {
	child: LoadState;
	parent: LoadState | undefined;
	delegated: boolean;
}): SubagentTranscriptState {
	if (child.type === "error" || parent?.type === "error") return "unavailable";
	if (parent && !delegated) return parent.type === "ready" ? "unavailable" : "loading";
	return child.type === "ready" ? "ready" : "loading";
}

export type SubagentDisplayStatus = "working" | "waiting" | "done" | "failed" | "cancelled";

export function subagentDisplayStatus(
	child: SessionTree | undefined,
	fallback?: { type: string; reason?: string },
	isVisiblePermission?: IsVisiblePermission,
): SubagentDisplayStatus {
	// A session parked on a prompt still runs, so the prompt check goes first.
	if (child && sessionTreeHasPendingInteractions(child, isVisiblePermission)) return "waiting";
	const status = child?.session.status;
	if (status?.running) return "working";
	if (
		status?.runState.type === "error" ||
		(fallback?.type === "incomplete" && fallback.reason === "error")
	) {
		return "failed";
	}
	if (
		status?.runState.type === "streaming" ||
		status?.runState.type === "cancelling" ||
		status?.runState.type === "reverting"
	) {
		return "working";
	}
	if (fallback?.type === "incomplete" && fallback.reason === "cancelled") return "cancelled";
	if (fallback?.type === "running") return "working";
	return "done";
}

export const isActiveSubagentStatus = (status: SubagentDisplayStatus): boolean =>
	status === "working" || status === "waiting";

/**
 * A delegation row's status. The child session's live state wins while it
 * runs (a background `subagent` call completes immediately, long before its
 * child); afterwards the call's own outcome distinguishes stopped and failed
 * runs from an aborted child that merely went idle.
 */
export function delegationStatus(
	childStatus: SubagentDisplayStatus | undefined,
	toolStatus: { type: string; reason?: string } | undefined,
): SubagentDisplayStatus {
	if (childStatus && isActiveSubagentStatus(childStatus)) return childStatus;
	if (toolStatus?.type === "incomplete") {
		return toolStatus.reason === "cancelled" ? "cancelled" : "failed";
	}
	if (childStatus) return childStatus;
	return toolStatus?.type === "running" || toolStatus?.type === "requires-action"
		? "working"
		: "done";
}

/** "code-reviewer" → "Code Reviewer". */
export const subagentTypeLabel = (agent: string | undefined): string =>
	agent
		? agent.replaceAll(/[-_]+/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase())
		: "Subagent";
