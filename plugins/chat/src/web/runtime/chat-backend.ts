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
	const ownedSessions = new Set<string>();
	const turns = new TurnLedger(ownedSessions);
	const markTurnStarted = (chatId: string) => {
		turns.markStarted(chatId);
	};

	const remember = (ref: OpenCodeSessionRef) => {
		ownedSessions.add(ref.id);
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
			withPendingPrompts(withMissedTurnRecovery(services.events(), turns), () => [
				...sessionClients.values(),
			]),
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

type TurnPhase = "active" | "finished";

/**
 * Which chats owned by this backend have a turn in flight and whether that
 * turn has already delivered its final assistant reply.
 *
 * Scoped to `owned` chats (opened/created on this backend plus any child
 * sessions whose `parentID` is owned) so unrelated panes sharing the
 * window-wide stream never churn `#phase` or trigger cross-pane resyncs.
 * Entries exist only while a turn is in flight and are deleted on `idle`,
 * `session.error`, `session.deleted`, and `dispose()`.
 *
 * A turn only ends on a final assistant message (`error`, or a non-empty
 * `finish` other than `tool-calls` and `unknown`, matching `endsAssistantRun`
 * in `plan-projection.ts`) or a terminal `session.error`. The server reports
 * `busy` once more between that final message and `idle`, so `busy` never
 * re-arms a finished turn; a new prompt or assistant message does. Streamed parts
 * (`message.part.*`) never arm a turn on their own, so late cleanup parts
 * after `idle` cannot re-arm recovery.
 *
 * Every subscriber on the shared stream receives the same event object
 * reference from `event-batcher`, so the verdict is memoized once per event
 * (`#verdicts`) and shared across threads without losing per-subscriber
 * subscription boundaries.
 */
class TurnLedger {
	readonly #owned: Set<string>;
	readonly #phase = new Map<string, TurnPhase>();
	readonly #verdicts = new WeakMap<OpenCodeServerEvent, OpenCodeServerEvent | null>();

	constructor(owned: Set<string>) {
		this.#owned = owned;
	}

	markStarted(chatId: string): void {
		this.#owned.add(chatId);
		this.#phase.set(chatId, "active");
	}

	markNotStarted(chatId: string): void {
		if (this.#phase.get(chatId) === "active") this.#phase.delete(chatId);
	}

	clear(): void {
		this.#phase.clear();
	}

	/**
	 * Memoized per event object so every subscriber to the same stream sees the
	 * same recovery decision without double-mutating state.
	 */
	resyncFor(event: OpenCodeServerEvent): OpenCodeServerEvent | null {
		if (this.#verdicts.has(event)) return this.#verdicts.get(event) ?? null;
		const resync: OpenCodeServerEvent | null = this.#apply(event)
			? {
					type: STREAM_RECONNECTED_EVENT_TYPE,
					sessionId: undefined,
					raw: event.raw,
					properties: {},
				}
			: null;
		this.#verdicts.set(event, resync);
		return resync;
	}

	#apply(event: OpenCodeServerEvent): boolean {
		const chatId = event.sessionId;
		if (!chatId) return false;
		if (event.type === "session.created" || event.type === "session.updated") {
			const parentId = record(event.properties.info)?.parentID;
			if (typeof parentId === "string" && this.#owned.has(parentId)) {
				this.#owned.add(chatId);
			}
			return false;
		}
		if (event.type === "session.deleted") {
			this.#phase.delete(chatId);
			this.#owned.delete(chatId);
			return false;
		}
		if (!this.#owned.has(chatId)) return false;

		switch (event.type) {
			case "message.updated": {
				const info = record(event.properties.info);
				if (info?.role !== "assistant") return false;
				if (isFinalReply(info)) {
					if (this.#phase.has(chatId)) this.#phase.set(chatId, "finished");
				} else {
					this.#phase.set(chatId, "active");
				}
				return false;
			}
			case "session.status": {
				const status = record(event.properties.status)?.type;
				if (status === "idle") return this.#end(chatId);
				const working = status === "busy" || status === "retry";
				if (working && this.#phase.get(chatId) !== "finished") this.#phase.set(chatId, "active");
				return false;
			}
			case "session.idle":
				return this.#end(chatId);
			case "session.error":
				this.#phase.delete(chatId);
				return false;
			default:
				return false;
		}
	}

	/** Whether the turn that just ended never delivered its final reply. */
	#end(chatId: string): boolean {
		const missed = this.#phase.get(chatId) === "active";
		this.#phase.delete(chatId);
		return missed;
	}
}

function isFinalReply(info: Record<string, unknown>): boolean {
	if (info.error) return true;
	const finish = info.finish;
	return (
		typeof finish === "string" &&
		finish.length > 0 &&
		finish !== "tool-calls" &&
		finish !== "unknown"
	);
}

function deliver(listener: (event: OpenCodeServerEvent) => void, event: OpenCodeServerEvent): void {
	try {
		listener(event);
	} catch (error) {
		console.error("[kilo.chat] A turn-recovery listener threw", error);
	}
}

/**
 * If a turn reaches `idle` without delivering a final assistant message (for
 * example when stream events were missed while a resync or mount was in
 * flight), emit a resync so every subscribed thread re-reads the server and
 * the reply is not left unfinished ("You stopped after 0s"). Forwards every
 * `subscribe` directly to `source` so `event-batcher` and outer wrappers like
 * `withPendingPrompts` keep their per-subscriber boundaries.
 */
function withMissedTurnRecovery(
	source: OpenCodeEventSourceLike,
	turns: TurnLedger,
): OpenCodeEventSourceLike {
	return {
		dispose: () => {
			turns.clear();
			source.dispose();
		},
		subscribe: (listener) => {
			let active = true;
			const unsubscribe = source.subscribe((event) => {
				const resync = turns.resyncFor(event);
				deliver(listener, event);
				if (resync && active) deliver(listener, resync);
			});
			return () => {
				active = false;
				unsubscribe();
			};
		},
	};
}
