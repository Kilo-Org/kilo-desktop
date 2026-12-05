import type { SessionMessageInfo } from "@kilocode/client";
import { createContext, useContext, useRef } from "react";

import { useChatSessionId } from "../runtime/store/chat-session";
import { useSessionInteractions, useSessionSlice } from "../runtime/store/hooks";
import {
	ownsPermission,
	pendingOwnership,
	resolvePart,
	type AssistantContent,
	type PartRef,
} from "../timeline/timeline-parts";
import { turnMessagesOf } from "../timeline/transcript-items";

/** Where a transcript row sits: its turn, and whether that turn is live or the latest. */
export interface TurnScope {
	readonly turnId: string;
	/** The session runs this turn now. */
	readonly live: boolean;
	/** It is the session's latest turn. */
	readonly latest: boolean;
	/** The `AssistantTextRow.key` actively streaming in this turn, if any. */
	readonly streamingTextKey?: string | undefined;
}

const NO_TURN: TurnScope = {
	turnId: "",
	live: false,
	latest: false,
	streamingTextKey: undefined,
};

export const TurnScopeContext = createContext<TurnScope>(NO_TURN);

/** The turn the enclosing row belongs to. */
export const useTurnScope = (): TurnScope => useContext(TurnScopeContext);

/** The stored part a row names, re-rendering only when that part changes. */
export function usePart(ref: PartRef): AssistantContent | undefined {
	return useSessionSlice(
		useChatSessionId(),
		(session) => resolvePart(session.messages, ref, session.messageIndex),
		undefined,
	);
}

const NO_PARTS: readonly (AssistantContent | undefined)[] = [];

/**
 * The stored parts several refs name, in order: one array that keeps its
 * identity while every part is the same object, so a token streamed into
 * another part re-renders nothing here.
 */
export function useParts(refs: readonly PartRef[]): readonly (AssistantContent | undefined)[] {
	const last = useRef<readonly (AssistantContent | undefined)[]>(NO_PARTS);
	return useSessionSlice(
		useChatSessionId(),
		(session) => {
			const parts = refs.map((ref) => resolvePart(session.messages, ref, session.messageIndex));
			const previous = last.current;
			if (
				previous.length === parts.length &&
				parts.every((part, index) => part === previous[index])
			) {
				return previous;
			}
			last.current = parts;
			return parts;
		},
		NO_PARTS,
	);
}

const NO_MESSAGES: readonly SessionMessageInfo[] = [];

/** The enclosing turn's stored messages (its prompt and steps). */
export function useTurnMessages(): readonly SessionMessageInfo[] {
	const { turnId } = useTurnScope();
	return useSessionSlice(
		useChatSessionId(),
		(session) => (turnId ? turnMessagesOf(session.messages, turnId) : NO_MESSAGES),
		NO_MESSAGES,
	);
}

/** Whether a pending permission or question waits on the call `callId` made in `stepId`. */
export function useCallWaiting(callId: string | undefined, stepId: string): boolean {
	const interactions = useSessionInteractions(useChatSessionId());
	if (!callId) return false;
	const ownership = pendingOwnership(interactions);
	return ownership.questions.has(callId) || ownsPermission(ownership, callId, new Set([stepId]));
}
