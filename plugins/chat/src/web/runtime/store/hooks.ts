import type { SessionMessageInfo } from "@kilocode/client";
import {
	createContext,
	createElement,
	useContext,
	useSyncExternalStore,
	type ReactNode,
} from "react";

import type { ChatStore } from "./chat-store";
import type {
	ChatSession,
	OlderHistory,
	SessionInteractions,
	SessionStatus,
	Transcript,
} from "./types";

const ChatStoreContext = createContext<ChatStore | null>(null);

export function ChatStoreProvider({ store, children }: { store: ChatStore; children: ReactNode }) {
	return createElement(ChatStoreContext.Provider, { value: store }, children);
}

/** The window's chat store; null outside a `ChatStoreProvider`. */
export function useChatStore(): ChatStore | null {
	return useContext(ChatStoreContext);
}

const NO_MESSAGES: Transcript = [];
const NO_STATUS: SessionStatus = {
	loadState: { type: "idle" },
	running: false,
	runState: { type: "idle" },
	olderHistory: { type: "complete" },
};
const NO_INTERACTIONS: SessionInteractions = {
	permissions: { pending: {}, resolved: {} },
	questions: { pending: {}, answered: {}, rejected: {} },
};

const noSubscription = () => () => undefined;

/**
 * One slice of a session, re-rendering only when it changes (the fallback
 * outside a `ChatStoreProvider`). `select` must
 * return a value that keeps its identity while unchanged (a slice of the
 * session's state, a primitive).
 */
export function useSessionSlice<T>(
	sessionId: string | null | undefined,
	select: (session: ChatSession) => T,
	fallback: T,
): T {
	const store = useChatStore();
	const subscribe = (listener: () => void) =>
		store && sessionId ? store.subscribe(sessionId, listener) : noSubscription();
	const read = () => {
		const session = store && sessionId ? store.getSession(sessionId) : undefined;
		return session ? select(session) : fallback;
	};
	return useSyncExternalStore(subscribe, read, read);
}

/** The session's loaded messages, in transcript order. */
export const useSessionMessages = (sessionId: string | null | undefined): Transcript =>
	useSessionSlice(sessionId, (session) => session.messages, NO_MESSAGES);

/** The message a staged revert would remove from on (it and everything after), if one is staged. */
export const useRevertBoundary = (sessionId: string | null | undefined): string | undefined =>
	useSessionSlice(sessionId, (session) => session.info?.revert?.messageID, undefined);

/** Whether the session is loaded, running, and has older messages to load. */
export const useSessionStatus = (sessionId: string | null | undefined): SessionStatus =>
	useSessionSlice(sessionId, (session) => session.status, NO_STATUS);

/** What the session waits on (permissions and questions), and what was answered. */
export const useSessionInteractions = (sessionId: string | null | undefined): SessionInteractions =>
	useSessionSlice(sessionId, (session) => session.interactions, NO_INTERACTIONS);

/** The session's older history as the transcript sees it: hidden messages, and what the server holds. */
export interface OlderHistoryView {
	/** Loaded messages the transcript doesn't show yet. */
	readonly hidden: number;
	readonly server: OlderHistory;
}

const NO_OLDER_HISTORY: OlderHistoryView = { hidden: 0, server: { type: "complete" } };
const olderHistoryViews = new WeakMap<ChatSession, OlderHistoryView>();

export const useOlderHistory = (sessionId: string | null | undefined): OlderHistoryView =>
	useSessionSlice(
		sessionId,
		(session) => {
			const previous = olderHistoryViews.get(session);
			if (previous) return previous;
			const view = { hidden: session.hiddenCount, server: session.status.olderHistory };
			olderHistoryViews.set(session, view);
			return view;
		},
		NO_OLDER_HISTORY,
	);

const hiddenSlices = new WeakMap<Transcript, { hidden: number; slice: Transcript }>();

/** The loaded messages the transcript doesn't show yet (oldest first), for the conversation map. */
export const hiddenMessagesOf = (
	session: Pick<ChatSession, "messages" | "hiddenCount">,
): Transcript => {
	if (session.hiddenCount === 0) return NO_MESSAGES;
	const cached = hiddenSlices.get(session.messages);
	if (cached?.hidden === session.hiddenCount) return cached.slice;
	const slice = session.messages.slice(0, session.hiddenCount);
	hiddenSlices.set(session.messages, { hidden: session.hiddenCount, slice });
	return slice;
};

export const useHiddenMessages = (sessionId: string | null | undefined): Transcript =>
	useSessionSlice(sessionId, hiddenMessagesOf, NO_MESSAGES);

/** One of the session's messages by id; re-renders only when that message changes. */
export const useMessage = (
	sessionId: string | null | undefined,
	messageId: string,
): SessionMessageInfo | undefined =>
	useSessionSlice(
		sessionId,
		(session) => {
			const position = session.messageIndex.get(messageId);
			return position === undefined ? undefined : session.messages[position];
		},
		undefined,
	);
