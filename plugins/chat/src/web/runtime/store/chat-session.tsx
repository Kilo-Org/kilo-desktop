import type { FormInfo, SessionInfo } from "@kilocode/client";
import type { OpenCodeThreadState } from "@kilo-desktop/react-opencode";
import { createContext, useContext, useEffect, useSyncExternalStore, type ReactNode } from "react";

import type { ChatStore } from "./chat-store";
import { threadStateOf } from "./compat-threads";
import { useChatStore, useSessionInteractions, useSessionSlice } from "./hooks";
import type { SessionInteractions } from "./types";

/*
 * The chat a transcript, plan or subagent pane shows, named once for every
 * component under it: they read the session from the window's `ChatStore`
 * by this id, never from a chat runtime. A draft (no chat yet) names none.
 */

const ChatSessionContext = createContext<string | null>(null);

export function ChatSessionProvider({
	sessionId,
	children,
}: {
	sessionId: string | null | undefined;
	children: ReactNode;
}) {
	return (
		<ChatSessionContext.Provider value={sessionId ?? null}>{children}</ChatSessionContext.Provider>
	);
}

/** The chat the enclosing pane shows; undefined for a draft. */
export const useChatSessionId = (): string | undefined =>
	useContext(ChatSessionContext) ?? undefined;

/** The shown chat's session info, re-rendering only when it changes. */
export const useChatSessionInfo = (): SessionInfo | undefined =>
	useSessionSlice(useChatSessionId(), (session) => session.info ?? undefined, undefined);

const NO_QUESTIONS: readonly FormInfo[] = [];
const pendingQuestionLists = new WeakMap<SessionInteractions, readonly FormInfo[]>();

/** The session's pending question forms, kept by identity while they are the same ones. */
export function pendingQuestionsOf(interactions: SessionInteractions): readonly FormInfo[] {
	const cached = pendingQuestionLists.get(interactions);
	if (cached) return cached;
	const pending = Object.values(interactions.questions.pending);
	const list = pending.length === 0 ? NO_QUESTIONS : pending;
	pendingQuestionLists.set(interactions, list);
	return list;
}

/** The shown chat's own pending questions (not its subagents'). */
export const usePendingQuestions = (): readonly FormInfo[] =>
	pendingQuestionsOf(useSessionInteractions(useChatSessionId()));

const noSubscription = () => () => undefined;

/**
 * TEMPORARY (until phase 6 ports its readers onto `ChatSession`): the
 * session and the sessions below it in react-opencode's thread state shape,
 * re-rendering on any change in the tree. Readers that need one slice
 * should select it with `useSessionSlice` instead.
 */
export function useSessionTreeState(
	sessionId: string | null | undefined,
): OpenCodeThreadState | undefined {
	const store = useChatStore();
	const subscribe = (listener: () => void) =>
		store && sessionId ? store.subscribeTree(sessionId, listener) : noSubscription();
	const read = () =>
		store && sessionId && store.getSession(sessionId) ? threadStateOf(store, sessionId) : undefined;
	return useSyncExternalStore(subscribe, read, read);
}

/** The shown chat and its subagents as thread state (see `useSessionTreeState`). */
export const useChatTreeState = (): OpenCodeThreadState | undefined =>
	useSessionTreeState(useChatSessionId());

/**
 * Holds the session in the window's store while the calling pane shows it
 * (loading it if it isn't loaded), and opens the window's event stream.
 */
export function useRetainedSession(
	store: ChatStore | null,
	sessionId: string | null | undefined,
	connect?: () => void,
): void {
	useEffect(() => {
		if (!store || !sessionId) return;
		connect?.();
		return store.retain(sessionId);
	}, [connect, sessionId, store]);
}
