import {
	createOpenCodeThreadState,
	type OpenCodeThreadState,
	type PendingUserMessage,
} from "@kilo-desktop/react-opencode";

import type { ChatStore } from "./chat-store";
import type { ChatSession, OutboxEntry } from "./types";

/*
 * TEMPORARY (removed in phase 6 of the assistant-ui replacement): the
 * store's session (and the sessions below it) in react-opencode's thread
 * state shape, for the readers not yet ported onto `ChatSession`
 * (`useSessionTreeState`). Built when read and cached per store session, so
 * it keeps its identity until the session (or a session below it) changes.
 * It carries only the messages the transcript shows: hidden ones (read in
 * the background) are left out until the reader scrolls to them.
 */

interface CachedThreadState {
	readonly session: ChatSession;
	readonly children: readonly OpenCodeThreadState[];
	readonly state: OpenCodeThreadState;
}

const threadStateCaches = new WeakMap<ChatStore, Map<string, CachedThreadState>>();
const emptyStates = new Map<string, OpenCodeThreadState>();
const pendingByOutbox = new WeakMap<readonly OutboxEntry[], Record<string, PendingUserMessage>>();

const pendingMessagesOf = (outbox: readonly OutboxEntry[]) => {
	let pending = pendingByOutbox.get(outbox);
	if (!pending) {
		pending = Object.fromEntries(
			outbox
				.filter((entry) => entry.kind !== "compaction")
				.map((entry) => [entry.clientId, entry as PendingUserMessage]),
		);
		pendingByOutbox.set(outbox, pending);
	}
	return pending;
};

/** The thread's sync marker, kept while its history wasn't read again. */
const syncOf = (
	previous: OpenCodeThreadState["sync"] | undefined,
	lastHistoryLoadAt: number | undefined,
): OpenCodeThreadState["sync"] => {
	if (previous && previous.lastHistoryLoadAt === lastHistoryLoadAt) return previous;
	return lastHistoryLoadAt === undefined ? {} : { lastHistoryLoadAt };
};

/** The messages the transcript shows, kept by identity while they are the same ones. */
const shownMessagesOf = (session: ChatSession, previous: OpenCodeThreadState | undefined) => {
	if (session.hiddenCount === 0) return session.messages;
	const shown = session.messages.slice(session.hiddenCount);
	const before = previous?.messages;
	return before &&
		before.length === shown.length &&
		shown.every((message, index) => message === before[index])
		? before
		: shown;
};

const emptyThreadState = (sessionId: string) => {
	let state = emptyStates.get(sessionId);
	if (!state) {
		state = createOpenCodeThreadState(sessionId);
		emptyStates.set(sessionId, state);
	}
	return state;
};

/** The store's session (and the sessions below it) as react-opencode's thread state. */
export function threadStateOf(
	store: ChatStore,
	sessionId: string,
	ancestors: ReadonlySet<string> = new Set(),
): OpenCodeThreadState {
	const session = store.getSession(sessionId);
	if (!session) return emptyThreadState(sessionId);
	let cache = threadStateCaches.get(store);
	if (!cache) {
		cache = new Map();
		threadStateCaches.set(store, cache);
	}
	const below = new Set([...ancestors, sessionId]);
	const children = session.childSessionIds
		.filter((childId) => !below.has(childId) && store.getSession(childId))
		.map((childId) => threadStateOf(store, childId, below));
	const cached = cache.get(sessionId);
	if (
		cached?.session === session &&
		cached.children.length === children.length &&
		cached.children.every((child, index) => child === children[index])
	) {
		return cached.state;
	}
	const sameChildren =
		cached &&
		cached.children.length === children.length &&
		cached.children.every((child, index) => child === children[index]);
	const { status } = session;
	const state: OpenCodeThreadState = {
		sessionId,
		session: session.info,
		running: status.running,
		loadState: status.loadState,
		...(status.olderHistory.type === "complete" ? {} : { olderHistory: status.olderHistory }),
		runState: status.runState,
		messages: shownMessagesOf(session, cached?.state),
		...(session.hiddenCount > 0 ? { allMessages: session.messages } : {}),
		childSessionsById: sameChildren
			? cached.state.childSessionsById
			: Object.fromEntries(children.map((child) => [child.sessionId, child])),
		pendingUserMessages: pendingMessagesOf(session.outbox),
		interactions: session.interactions,
		sync: syncOf(cached?.state.sync, session.lastHistoryLoadAt),
	};
	cache.set(sessionId, { session, children, state });
	return state;
}
