import type { FormInfo, PermissionRequest } from "@kilocode/client";

import { walkSessionTree, type SessionTree } from "../runtime/store/session-tree";
import { subagentCallForChild, subagentTaskTitle } from "../subagents/subagent-state";
import { questionCallId } from "../timeline/timeline-parts";

/**
 * Prompts (permissions + questions) waiting on the user across a chat's
 * session family: the chat's own session plus every subagent below it.
 * Kilo raises a subagent's prompt on the child session, so without this
 * walk a subagent blocks silently. Questions are the question tool's forms.
 */
export type PendingInteractions = {
	/** The chat's own session; prompts from any other session came from a subagent. */
	rootSessionId: string | undefined;
	/** The transcript's own session (the scoped subagent's session, else `rootSessionId`). */
	activeSessionId: string | undefined;
	permissions: readonly PermissionRequest[];
	questions: readonly FormInfo[];
	/** Display titles for subagent sessions that currently hold a prompt. */
	subagentTitles: ReadonlyMap<string, string>;
};

export const EMPTY_PENDING_INTERACTIONS: PendingInteractions = {
	rootSessionId: undefined,
	activeSessionId: undefined,
	permissions: [],
	questions: [],
	subagentTitles: new Map(),
};

const sameItems = <T>(left: readonly T[], right: readonly T[]) =>
	left.length === right.length && left.every((item, index) => item === right[index]);

/** Whether two collections hold the same prompts, so a consumer needn't re-render. */
export function samePendingInteractions(
	left: PendingInteractions,
	right: PendingInteractions,
): boolean {
	return (
		left === right ||
		(left.rootSessionId === right.rootSessionId &&
			left.activeSessionId === right.activeSessionId &&
			sameItems(left.permissions, right.permissions) &&
			sameItems(left.questions, right.questions) &&
			left.subagentTitles.size === right.subagentTitles.size &&
			[...left.subagentTitles].every(([id, title]) => right.subagentTitles.get(id) === title))
	);
}

/*
 * v2 prompts carry no time, but Kilo's ids (`per_…`, `frm_…`) ascend in
 * creation order after their prefix, so comparing that part orders prompts
 * oldest-first across sessions and across permissions and questions.
 */
const creationKey = (id: string) => id.slice(id.indexOf("_") + 1);

/** Orders prompts oldest-first by their ids. */
export function byCreation(a: { id: string }, b: { id: string }): number {
	const left = creationKey(a.id);
	const right = creationKey(b.id);
	return left < right ? -1 : left > right ? 1 : 0;
}

function taskTitleForChild(parent: SessionTree, childSessionId: string): string | undefined {
	const call = subagentCallForChild(parent.session.messages, childSessionId);
	return call ? subagentTaskTitle(call) : undefined;
}

/**
 * Collects pending prompts for the chat rooted at `tree`.
 *
 * - `scopeSessionId` narrows the walk to one subagent and its descendants
 *   (the subagent pane); omit it for the whole family (the chat composer).
 */
export function collectPendingInteractions({
	tree,
	scopeSessionId,
}: {
	tree: SessionTree | undefined;
	scopeSessionId?: string | undefined;
}): PendingInteractions {
	const permissions: PermissionRequest[] = [];
	const questions: FormInfo[] = [];
	const subagentTitles = new Map<string, string>();

	const rootSessionId = tree?.session.sessionId;
	if (tree) {
		const inScope = new Set<string>();
		for (const { tree: entry, parent } of walkSessionTree(tree)) {
			const { session } = entry;
			const scoped =
				!scopeSessionId ||
				session.sessionId === scopeSessionId ||
				(parent !== undefined && inScope.has(parent.session.sessionId));
			if (!scoped) continue;
			inScope.add(session.sessionId);

			const ownPermissions = Object.values(session.interactions.permissions.pending);
			const ownQuestions = Object.values(session.interactions.questions.pending);
			if (ownPermissions.length === 0 && ownQuestions.length === 0) continue;
			permissions.push(...ownPermissions);
			questions.push(...ownQuestions);
			if (entry === tree || !parent) continue;
			const title = taskTitleForChild(parent, session.sessionId) ?? session.info?.title;
			if (title) subagentTitles.set(session.sessionId, title);
		}
	}

	const activeSessionId = scopeSessionId ?? rootSessionId;
	if (permissions.length === 0 && questions.length === 0) {
		return tree || scopeSessionId
			? { ...EMPTY_PENDING_INTERACTIONS, rootSessionId, activeSessionId }
			: EMPTY_PENDING_INTERACTIONS;
	}
	return {
		rootSessionId,
		activeSessionId,
		permissions: permissions.toSorted(byCreation),
		questions: questions.toSorted(byCreation),
		subagentTitles,
	};
}

export type SubagentOrigin = { title: string | undefined };

/** Where a prompt came from when it is not the chat's own session; `undefined` for the chat itself. */
export function subagentOriginOf(
	interactions: PendingInteractions,
	sessionId: string | undefined,
): SubagentOrigin | undefined {
	if (!interactions.rootSessionId || !sessionId || sessionId === interactions.rootSessionId) {
		return undefined;
	}
	return { title: interactions.subagentTitles.get(sessionId) };
}

export type VisibleInteractionPrompts = Pick<PendingInteractions, "permissions" | "questions"> & {
	readonly activeSessionId?: string | undefined;
};

const RUNNING_STATUS = { type: "running" } as const;

/**
 * Whether a tool call owns a pending prompt that is actually shown to the user.
 *
 * Auto-approved permissions stay in the session's raw interactions until the
 * reply settles, while `PendingInteractionsProvider` hides them from the UI.
 * Matching against visible prompts keeps those tool rows spinning instead of
 * flashing a waiting/warning state.
 */
function toolHasVisiblePrompt(
	toolCallId: string | undefined,
	interactions: VisibleInteractionPrompts,
): boolean {
	const { permissions, questions, activeSessionId } = interactions;
	if (permissions.length === 0 && questions.length === 0) return false;
	const matchesUnattributedSession = (requestSessionId: string | undefined) =>
		!activeSessionId || !requestSessionId || requestSessionId === activeSessionId;
	const matchesPrompt = (callID: string | undefined, requestSessionId: string | undefined) =>
		callID ? !toolCallId || callID === toolCallId : matchesUnattributedSession(requestSessionId);
	return (
		permissions.some((request) => matchesPrompt(request.source?.id, request.sessionID)) ||
		questions.some((request) => matchesPrompt(questionCallId(request), request.sessionID))
	);
}

/**
 * Normalizes a tool call's projected status against the prompts actually shown
 * to the user. When `interactions` is `null` (rendered outside a chat
 * transcript's `PendingInteractionsProvider`), the raw status is preserved.
 */
export function resolveToolCallStatus<T extends { readonly type: string } | undefined>(
	status: T,
	toolCallId: string | undefined,
	interactions: VisibleInteractionPrompts | null,
): T | { readonly type: "running" } {
	if (status?.type !== "requires-action" || interactions === null) return status;
	return toolHasVisiblePrompt(toolCallId, interactions) ? status : RUNNING_STATUS;
}
