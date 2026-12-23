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
	const turns = new TurnLedger();
	const markTurnStarted = (chatId: string) => {
		turns.markStarted(chatId);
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
					(chatId) => turns.markNotStarted(chatId),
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
				turns,
			),
	};
}

function withPromptStartTracking(
	client: KiloClient,
	chatId: string,
	onStart: (chatId: string) => void,
	onFailed: (chatId: string) => void,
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
					return async (...args: Parameters<typeof session.promptAsync>) => {
						onStart(chatId);
						try {
							return await session.promptAsync(...args);
						} catch (error) {
							// Nothing reached the server: no turn will ever go idle.
							onFailed(chatId);
							throw error;
						}
					};
				},
			});
		},
	});
}

/** The event fields the turn ledger reads, without trusting the server's payload shape. */
function record(value: unknown): Record<string, unknown> | null {
	return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
}

/**
 * Which chats have a turn in flight and which already delivered an assistant
 * reply that ended it.
 *
 * A turn only ends on a final assistant message: `finish` other than
 * `tool-calls` (an intermediate step hands off to tools and the turn goes on)
 * or an error. Parts arriving after the end are cleanup output, not a new turn.
 * One ledger per backend: every thread in the pane shares the window's stream,
 * so the same events are applied once and only the missed-turn verdict is
 * broadcast (see `withMissedTurnRecovery`).
 */
class TurnLedger {
	readonly #active = new Set<string>();
	readonly #finished = new Set<string>();

	markStarted(chatId: string): void {
		this.#active.add(chatId);
		this.#finished.delete(chatId);
	}

	markNotStarted(chatId: string): void {
		this.#active.delete(chatId);
		this.#finished.delete(chatId);
	}

	/** Applies the event; true when it ended a turn that never delivered a final reply. */
	apply(event: OpenCodeServerEvent): boolean {
		const chatId = event.sessionId;
		if (!chatId) return false;
		switch (event.type) {
			case "message.part.updated":
			case "message.part.delta":
				if (!this.#finished.has(chatId)) this.#active.add(chatId);
				return false;
			case "message.updated": {
				const info = record(event.properties.info);
				if (info?.role !== "assistant") return false;
				if (isFinalReply(info)) this.#finished.add(chatId);
				else {
					this.#active.add(chatId);
					this.#finished.delete(chatId);
				}
				return false;
			}
			case "session.status": {
				const status = record(event.properties.status)?.type;
				if (status === "idle") return this.#end(chatId);
				if (status === "busy" || status === "retry") this.markStarted(chatId);
				return false;
			}
			case "session.idle":
				return this.#end(chatId);
			default:
				return false;
		}
	}

	/** Whether the turn that just ended never delivered its final reply. */
	#end(chatId: string): boolean {
		const missed = this.#active.has(chatId) && !this.#finished.has(chatId);
		this.#active.delete(chatId);
		this.#finished.delete(chatId);
		return missed;
	}
}

function isFinalReply(info: Record<string, unknown>): boolean {
	if (info.error) return true;
	const finish = info.finish;
	return typeof finish === "string" && finish !== "tool-calls";
}

/**
 * If a turn reaches `idle` without delivering a final assistant message (for
 * example when stream events were missed while a resync or mount was in
 * flight), emit a resync so every thread re-reads the server and the reply is
 * not left unfinished ("You stopped after 0s"). One upstream subscription
 * feeds every thread: the missed-turn verdict must be shared, not consumed by
 * whichever thread's listener runs first.
 */
function withMissedTurnRecovery(
	source: OpenCodeEventSourceLike,
	turns: TurnLedger,
): OpenCodeEventSourceLike {
	const listeners = new Set<(event: OpenCodeServerEvent) => void>();
	let upstream: (() => void) | undefined;
	let disposed = false;

	const broadcast = (event: OpenCodeServerEvent) => {
		for (const listener of [...listeners]) listener(event);
	};

	const start = () => {
		upstream ??= source.subscribe((event) => {
			const missed = turns.apply(event);
			broadcast(event);
			if (missed) broadcast(RESYNC_EVENT);
		});
	};

	return {
		dispose: () => {
			disposed = true;
			listeners.clear();
			upstream?.();
			upstream = undefined;
			source.dispose();
		},
		subscribe: (listener) => {
			listeners.add(listener);
			if (!disposed) start();
			return () => listeners.delete(listener);
		},
	};
}

const RESYNC_EVENT: OpenCodeServerEvent = {
	type: STREAM_RECONNECTED_EVENT_TYPE,
	sessionId: undefined,
	raw: undefined,
	properties: {},
};
