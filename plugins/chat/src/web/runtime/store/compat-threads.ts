import type { AppendMessage, ThreadUserMessagePart } from "@assistant-ui/react";
import {
	createOpenCodeThreadState,
	type OpenCodeThreadControllerLike,
	type OpenCodeThreadSource,
	type OpenCodeThreadState,
	type OpenCodeUserMessageOptions,
	type PendingUserMessage,
} from "@kilo-desktop/react-opencode";

import type { ChatDraft, ChatDraftOptions, ChatStore } from "./chat-store";
import type { ChatSession, KiloPromptSender, OutboxEntry } from "./types";

/*
 * TEMPORARY (removed in phase 6 of the assistant-ui replacement): the
 * react-opencode runtime fed from the window's `ChatStore`, so the transcript
 * UI built on assistant-ui keeps working while it moves onto the store.
 *
 * - Each runtime gets its own `OpenCodeThreadSource`, carrying how its pane
 *   sends prompts; every source's controllers read the one store, so a chat
 *   shown in an agent, plan and subagent pane is held and synced once.
 * - A controller's state is the store's session as react-opencode's thread
 *   state, its subagent sessions nested under `childSessionsById`. It is
 *   built when read and cached per store session, so it keeps its identity
 *   until the session (or a session below it) changes.
 * - The runtime gets only the messages the transcript shows: hidden ones
 *   (read in the background) are left out until the reader scrolls to them,
 *   so assistant-ui never projects or renders the whole history.
 * - Subscribing to a controller retains its session (a pane shows it).
 */

// The attachment carries a name and content type its parts do not, so they
// ride along rather than being dropped at the flatten.
export const flattenMessageParts = (message: AppendMessage): readonly ThreadUserMessagePart[] =>
	[
		...message.content,
		...(message.attachments?.flatMap((attachment) =>
			(attachment.content ?? []).map((part) => ({
				...part,
				...(attachment.name != null && {
					filename: (part as { filename?: string }).filename ?? attachment.name,
				}),
				...(attachment.contentType != null && { contentType: attachment.contentType }),
			})),
		) ?? []),
	] as readonly ThreadUserMessagePart[];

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

/** How a runtime's controllers send prompts, and what its draft does with a message nothing shows. */
export interface ChatStoreThreadsOptions extends ChatDraftOptions {
	readonly sender: KiloPromptSender;
}

export type ChatStoreThreads = OpenCodeThreadSource & {
	readonly draft: ChatDraft;
	/** Notes the composer's draft for the draft's session (see `ChatStore.createDraft`). */
	noteDraft(message: AppendMessage | undefined): void;
};

/** One runtime's view of the store's sessions, as react-opencode thread controllers. */
export function createChatStoreThreads(
	store: ChatStore,
	options: ChatStoreThreadsOptions,
): ChatStoreThreads {
	const controllers = new Map<string, OpenCodeThreadControllerLike>();
	const draft = store.createDraft(options);
	const sendOptions = (options_: OpenCodeUserMessageOptions | undefined) => ({
		...(options_?.model ? { model: options_.model } : {}),
		...(options_?.agent ? { agent: options_.agent } : {}),
	});

	const controllerFor = (sessionId: string): OpenCodeThreadControllerLike => {
		const existing = controllers.get(sessionId);
		if (existing) return existing;
		const staged = new Map<string, string>();
		const controller: OpenCodeThreadControllerLike = {
			getState: () => threadStateOf(store, sessionId),
			subscribe: (listener) => {
				const release = store.retain(sessionId);
				const unsubscribe = store.subscribeTree(sessionId, listener);
				return () => {
					unsubscribe();
					release();
				};
			},
			load: (force) => store.load(sessionId, { force: force === true }),
			refresh: () => store.load(sessionId, { force: true }),
			loadOlder: () => store.loadMore(sessionId),
			sendMessage: async (message, messageOptions) => {
				if (message.role !== "user") throw new Error("Kilo only supports sending user messages");
				await store.send(
					sessionId,
					flattenMessageParts(message),
					sendOptions(messageOptions),
					options.sender,
				);
			},
			stageMessage: async (message, messageOptions) => {
				if (message.role !== "user") throw new Error("Kilo only supports sending user messages");
				const clientId = store.stage(
					sessionId,
					flattenMessageParts(message),
					sendOptions(messageOptions),
				);
				staged.set(`local:${clientId}`, clientId);
			},
			sendStagedMessage: async (parentId, messageOptions) => {
				const clientId = staged.get(parentId);
				if (!clientId) return false;
				const sent = await store.sendStaged(
					sessionId,
					clientId,
					options.sender,
					messageOptions ? sendOptions(messageOptions) : undefined,
				);
				if (sent) staged.delete(parentId);
				return sent;
			},
			cancel: () => store.cancel(sessionId),
			revert: (messageId) => store.revert(sessionId, messageId),
			unrevert: () => store.unrevert(sessionId),
			fork: (messageId) => store.fork(sessionId, messageId),
			replyToPermission: (permissionId, response) =>
				store.replyToPermission(sessionId, permissionId, response),
			replyToQuestion: (questionId, answers) =>
				store.replyToQuestion(sessionId, questionId, answers),
			rejectQuestion: (questionId) => store.rejectQuestion(sessionId, questionId),
		};
		controllers.set(sessionId, controller);
		return controller;
	};

	return {
		draft,
		noteDraft: (message) =>
			draft.note(
				message
					? { parts: flattenMessageParts(message), options: {}, sender: options.sender }
					: undefined,
			),
		controllerFor,
		holdFirstMessage: (message, messageOptions) => {
			if (message.role !== "user") {
				return Promise.reject(new Error("Kilo only supports sending user messages"));
			}
			return draft.hold(flattenMessageParts(message), sendOptions(messageOptions), options.sender);
		},
		sessionTitle: (sessionId) => store.getSession(sessionId)?.info?.title,
	};
}
