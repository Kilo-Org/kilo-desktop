import { MessageNotSentError } from "@assistant-ui/react";
import {
	STREAM_RECONNECTED_EVENT_TYPE,
	type OpenCodeEventSourceLike,
	type OpenCodeRuntimeBackend,
	type OpenCodeServerEvent,
	type OpenCodeSessionRef,
} from "@assistant-ui/react-opencode";
import type { KiloClient } from "@kilocode/sdk/v2/client";

import type { ChatServices } from "./chat-services";
import { createDeferredKiloClient } from "./deferred-client";
import { withPrefetchedHistory } from "./history-prefetch";
import { withLiveParts } from "./live-parts";
import { withPendingPrompts } from "./pending-prompts";
import { withPromptOptions, type PromptOptions } from "./prompt-options";
import { withMcpWarmup } from "./with-mcp-warmup";

export interface CreatedChat {
	readonly id: string;
	readonly directory: string | null;
	/** The work session the chat was created in, when the creator knows it. */
	readonly workSessionId?: string;
}

export interface ChatBackendOptions extends PromptOptions {
	readonly services: ChatServices;
	/** Where a chat lives, when known without asking the server. */
	readonly directoryOf: (chatId: string) => string | null;
	/** Creates the draft's chat on its first send. */
	readonly createChat: () => Promise<CreatedChat>;
	readonly onCreateFailed?: (error: unknown) => void;
}

const REQUEST_OPTIONS = { throwOnError: true } as const;

/**
 * The react-opencode backend for one agent pane's thread. Work sessions own the
 * chat list, so the thread list is always empty: the runtime opens the pane's
 * chat by id, or starts a draft whose first send creates the chat through
 * kilo.work-sessions (with this app's stamp, permission rules and work session).
 * Writes go to the chat's own directory; the event stream is the window's,
 * with the prompts the chat was already waiting on replayed to each thread
 * that subscribes (`withPendingPrompts`).
 */
export function createChatBackend(options: ChatBackendOptions): OpenCodeRuntimeBackend {
	const { services } = options;
	const directories = new Map<string, string>();
	const sessionClients = new Map<string, KiloClient>();
	const activeSessions = new Set<string>();
	const finishedAssistant = new Set<string>();

	const markTurnStarted = (chatId: string) => {
		activeSessions.add(chatId);
		finishedAssistant.delete(chatId);
	};

	const remember = (ref: OpenCodeSessionRef) => {
		if (ref.directory) directories.set(ref.id, ref.directory);
	};

	const directoryOf = async (chatId: string): Promise<string> => {
		const known = directories.get(chatId) ?? options.directoryOf(chatId);
		if (known) return known;
		const { data } = await services.globalClient.session.get(
			{ sessionID: chatId },
			REQUEST_OPTIONS,
		);
		if (!data?.directory) throw new Error(`Could not find where chat ${chatId} runs.`);
		directories.set(chatId, data.directory);
		return data.directory;
	};

	const getSessionClient = (ref: OpenCodeSessionRef) => {
		remember(ref);
		let client = sessionClients.get(ref.id);
		if (!client) {
			client = createDeferredKiloClient(async () => {
				const [connection, directory] = await Promise.all([
					services.connection(),
					directoryOf(ref.id),
				]);
				return withPromptStartTracking(
					withLiveParts(
						withPrefetchedHistory(
							withPromptOptions(
								withMcpWarmup(services.clients.directory(connection, directory)),
								options,
							),
							ref.id,
							services.history,
						),
						ref.id,
						services.liveParts,
					),
					ref.id,
					markTurnStarted,
				);
			});
			sessionClients.set(ref.id, client);
		}
		return client as never;
	};

	return {
		globalClient: services.globalClient as never,
		getSessionClient,
		listSessionPage: async () => ({ sessions: [] }),
		initializeSession: async () => {
			try {
				const chat = await options.createChat();
				const ref = { id: chat.id, ...(chat.directory ? { directory: chat.directory } : {}) };
				remember(ref);
				return ref;
			} catch (error) {
				options.onCreateFailed?.(error);
				// Nothing reached the server: the composer takes the draft back.
				throw new MessageNotSentError(error instanceof Error ? error.message : undefined);
			}
		},
		createEventSource: () =>
			withMissedTurnRecovery(
				withPendingPrompts(services.events(), () => [...sessionClients.values()]),
				activeSessions,
				finishedAssistant,
			),
	};
}

function withPromptStartTracking(
	client: KiloClient,
	chatId: string,
	onStart: (chatId: string) => void,
): KiloClient {
	return new Proxy(client, {
		get(target, prop, receiver) {
			if (prop !== "session") return Reflect.get(target, prop, receiver);
			const session = target.session;
			return new Proxy(session, {
				get(sessionTarget, sessionProp, sessionReceiver) {
					if (sessionProp !== "promptAsync") {
						return Reflect.get(sessionTarget, sessionProp, sessionReceiver);
					}
					return (...args: Parameters<typeof session.promptAsync>) => {
						onStart(chatId);
						return session.promptAsync(...args);
					};
				},
			});
		},
	});
}

/**
 * If a turn reaches `idle` without delivering a finished assistant message
 * (for example when stream events were missed while a resync or mount was in
 * flight), ask the thread controller to resync from the server so the reply
 * is not stuck unfinished ("You stopped after 0s").
 */
function withMissedTurnRecovery(
	source: OpenCodeEventSourceLike,
	activeSessions: Set<string>,
	finishedAssistant: Set<string>,
): OpenCodeEventSourceLike {
	return {
		dispose: () => source.dispose(),
		subscribe: (listener) =>
			source.subscribe((event: OpenCodeServerEvent) => {
				listener(event);
				const sessionId = event.sessionId;
				if (!sessionId) return;

				if (event.type === "message.part.updated" || event.type === "message.part.delta") {
					activeSessions.add(sessionId);
					return;
				}
				if (event.type === "message.updated") {
					const info = event.properties.info as
						| { role?: unknown; finish?: unknown; error?: unknown }
						| undefined;
					if (info?.role === "assistant") {
						if (info.finish || info.error) finishedAssistant.add(sessionId);
						else activeSessions.add(sessionId);
					}
					return;
				}
				const isIdle =
					event.type === "session.idle" ||
					(event.type === "session.status" &&
						(event.properties.status as { type?: unknown } | undefined)?.type === "idle");
				if (isIdle) {
					const missed = activeSessions.has(sessionId) && !finishedAssistant.has(sessionId);
					activeSessions.delete(sessionId);
					finishedAssistant.delete(sessionId);
					if (missed) {
						listener({
							type: STREAM_RECONNECTED_EVENT_TYPE,
							sessionId: undefined,
							raw: event.raw,
							properties: {},
						});
					}
					return;
				}
				if (event.type === "session.status") {
					const statusType = (event.properties.status as { type?: unknown } | undefined)?.type;
					if (statusType === "busy" || statusType === "retry") {
						activeSessions.add(sessionId);
						finishedAssistant.delete(sessionId);
					}
				}
			}),
	};
}
