import { useSessionSlice } from "../runtime/store/hooks";
import { useChatSessionId } from "../runtime/store/chat-session";
import type { ChatSession } from "../runtime/store/types";
import { useStableValue } from "@kilo-desktop/ui/hooks/use-stable";

import {
	getPlanProjectionForMessage,
	projectPlanThread,
	type PlanThreadProjection,
	type PlanThreadSource,
} from "./plan-projection";

const sources = new WeakMap<ChatSession, PlanThreadSource>();

/** What the plan projection reads of a stored session, kept per session object. */
export function planSourceOf(session: ChatSession): PlanThreadSource {
	const cached = sources.get(session);
	if (cached) return cached;
	const source: PlanThreadSource = {
		messages:
			session.hiddenCount > 0 ? session.messages.slice(session.hiddenCount) : session.messages,
		...(session.hiddenCount > 0 ? { allMessages: session.messages } : {}),
		running: session.status.running,
		runState: session.status.runState,
	};
	sources.set(session, source);
	return source;
}

const NO_PLANS: PlanThreadProjection = {
	byMessageId: new Map(),
	byAnchorCallId: new Map(),
	newest: undefined,
};

/** A session's plans, projected once per stored session. */
export function usePlanProjectionOf(sessionId: string | null | undefined): PlanThreadProjection {
	return useSessionSlice(
		sessionId,
		(session) => projectPlanThread(planSourceOf(session)),
		NO_PLANS,
	);
}

/** The shown chat's plans (none outside a chat). */
export function usePlanThreadProjection(): PlanThreadProjection {
	return usePlanProjectionOf(useChatSessionId());
}

const sameMembers = (
	left: ReadonlySet<string> | undefined,
	right: ReadonlySet<string> | undefined,
) =>
	left === right ||
	(left !== undefined &&
		right !== undefined &&
		left.size === right.size &&
		[...left].every((id) => right.has(id)));

const NO_CALLS: ReadonlySet<string> = new Set();
const hiddenCallSets = new WeakMap<PlanThreadProjection, ReadonlySet<string>>();

/** Every plan tool call the plan cards stand in for, across the session's turns. */
export function planHiddenCallIdsOf(projection: PlanThreadProjection): ReadonlySet<string> {
	const cached = hiddenCallSets.get(projection);
	if (cached) return cached;
	const ids = new Set<string>();
	for (const plan of projection.byAnchorCallId.values()) {
		for (const id of plan.hiddenCallIds) ids.add(id);
	}
	const set = ids.size === 0 ? NO_CALLS : ids;
	hiddenCallSets.set(projection, set);
	return set;
}

/**
 * The plan tool calls the session's plan cards stand in for, kept while their
 * ids don't change: the plans are projected again on every streamed token.
 */
export function usePlanHiddenCallIds(sessionId: string | null | undefined): ReadonlySet<string> {
	return (
		useStableValue(planHiddenCallIdsOf(usePlanProjectionOf(sessionId)), sameMembers) ?? NO_CALLS
	);
}

/** Whether the plan in the step `stepId` belongs to is ready, which ends its turn. */
export function isPlanReadyAt(
	projection: PlanThreadProjection,
	stepId: string | undefined,
): boolean {
	return (
		stepId !== undefined && getPlanProjectionForMessage(projection, stepId)?.status === "ready"
	);
}
