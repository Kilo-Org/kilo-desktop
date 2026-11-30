import type { OpenCodeClient } from "@kilocode/client";

import type { DomainObjectHandle, KernelSystem } from "@kilo-desktop/kernel";
import type { KiloServer, ServerConnection } from "@kilo-desktop/plugin-core/contracts";

import { ChatSelections } from "../selection/chat-selections";
import { createDeferredKiloClient } from "./deferred-client";
import { HistoryPrefetch, withPrefetchedHistory } from "./history-prefetch";
import { kiloClient } from "./kilo-client";
import { LiveParts, withLiveParts } from "./live-parts";
import { ChatStore } from "./store/chat-store";
import { createEventBatcher, type EventBatcher } from "./store/event-batcher";
import { EventConnection } from "./store/event-connection";
import { SERVER_CONNECTED, type KiloServerEvent } from "./store/events";

type ServerHandle = DomainObjectHandle<typeof KiloServer>;
type SystemHandle = DomainObjectHandle<typeof KernelSystem>;

/**
 * What every agent, plan and subagent pane in a window shares: how to reach
 * the Kilo server, its client, one event stream and one store of the chats
 * the window shows.
 *
 * - The connection comes from `kilo.core/server.connect()`, which waits for
 *   the server. It is read once per server start (a restart may change the
 *   address or password) and re-read after the server leaves `ready`.
 * - The window keeps its own subscription to the server's global stream
 *   (`EventConnection`; decision 51): the transcripts need live message parts,
 *   which kilo.core's main-process stream doesn't carry. kilo.core's stream
 *   stays the source of truth for chat status and activity. The stream opens
 *   with the first pane that needs it and stays until the window goes: a
 *   pane is unmounted whenever the person switches session, and a stream
 *   reopened per switch would miss what the server publishes meanwhile.
 *   It is redone at once when the system wakes or the server becomes ready
 *   again (and when the window's network returns, see `EventConnection`).
 * - Events are delivered in batches (`createEventBatcher`): each batch goes
 *   to `LiveParts` and then to the `ChatStore`, which commits it once. Any
 *   event about a chat drops its prefetched history; a reconnect drops all.
 * - Each chat's agent and model selection outlives its pane for the same
 *   reason (see `ChatSelections`).
 */
export class ChatServices {
	readonly selections = new ChatSelections();
	readonly #server: () => ServerHandle | null;
	readonly #system: () => SystemHandle | null;
	#watched: ServerHandle | null = null;
	#stopWatching: (() => void) | undefined;
	#stopWatchingSystem: (() => void) | undefined;
	#connection: Promise<ServerConnection> | undefined;
	#events: EventConnection | undefined;
	#batcher: EventBatcher;

	constructor(server: () => ServerHandle | null, system: () => SystemHandle | null = () => null) {
		this.#server = server;
		this.#system = system;
		this.#batcher = this.#createBatcher();
	}

	/** The running server's connection, waiting for it to be ready. */
	connection(): Promise<ServerConnection> {
		const server = this.#server();
		if (!server) return Promise.reject(new Error("The Kilo server isn't available."));
		this.#watch(server);
		if (!this.#connection) {
			const pending = server.methods.connect(undefined);
			this.#connection = pending;
			pending.catch(() => {
				if (this.#connection === pending) this.#connection = undefined;
			});
		}
		return this.#connection;
	}

	/** The window's client for the running server, waiting for it to be ready. */
	async kiloClient(): Promise<OpenCodeClient> {
		return kiloClient(await this.connection());
	}

	/** A client usable at once that follows the current connection. */
	readonly client: OpenCodeClient = createDeferredKiloClient(() => this.kiloClient());

	/** Chat histories loaded ahead of opening (see history-prefetch.ts). */
	readonly history = new HistoryPrefetch();

	/** The text of parts streaming now, for history read mid-stream (see live-parts.ts). */
	readonly liveParts = new LiveParts();

	/** `client` for transcripts: history reads served from prefetches and filled with live text. */
	readonly transcriptClient: OpenCodeClient = withLiveParts(
		withPrefetchedHistory(this.client, this.history),
		this.liveParts,
	);

	/** The chats the window shows, held once for every pane (see chat-store.ts). */
	readonly store = new ChatStore({ client: this.transcriptClient });

	/** Opens the window's event stream, if it isn't open yet; it stays open until `dispose`. */
	connectEvents(): void {
		if (this.#events) return;
		this.#events = new EventConnection({
			open: async ({ signal, onActivity }) => {
				const client = await this.kiloClient();
				return client.event.subscribe({ signal, onActivity });
			},
			onEvent: (event) => this.#receive(event),
		});
		this.#events.start();
		this.#watchSystem();
	}

	/** Redoes the event stream now: something suggests it may have missed events. */
	resyncEvents(reason: string): void {
		this.#events?.resync(reason);
	}

	/**
	 * Drops a permission request the server no longer waits on from every
	 * chat in the window, as if its reply had arrived on the stream (one
	 * answered while no chat was held would otherwise keep its card).
	 */
	settlePermission(permissionId: string, chatId: string): void {
		this.#batcher.push({
			type: "permission.replied",
			data: { sessionID: chatId, requestID: permissionId, reply: "once" },
			sessionId: chatId,
		});
	}

	/**
	 * Loads `chatId`'s snapshot directly into `store` ahead of opening so the
	 * pane renders from memory on its first commit. Best effort: failures are
	 * retried when the chat actually opens.
	 */
	prefetchSession(chatId: string): void {
		this.connectEvents();
		void this.store.prefetch(chatId);
	}

	/**
	 * Loads `chatId`'s history ahead, so opening it shows the transcript
	 * without a round trip. Best effort: a failure is the opening chat's to
	 * report when it loads.
	 */
	prefetchHistory(chatId: string): void {
		// The stream must be open for an event about the chat to drop a stale prefetch.
		this.connectEvents();
		void this.kiloClient()
			.then((client) => this.history.prefetch(chatId, client))
			.catch(() => undefined);
	}

	dispose(): void {
		this.history.clear();
		this.liveParts.clear();
		this.#stopWatching?.();
		this.#stopWatching = undefined;
		this.#watched = null;
		this.#stopWatchingSystem?.();
		this.#stopWatchingSystem = undefined;
		this.#events?.stop();
		this.#events = undefined;
		this.#batcher.dispose();
		this.#batcher = this.#createBatcher();
		this.store.dispose();
		this.#connection = undefined;
	}

	#receive(event: KiloServerEvent): void {
		if (event.type === SERVER_CONNECTED) this.history.clear();
		else this.history.invalidate(event.sessionId);
		this.#batcher.push(event);
	}

	#createBatcher(): EventBatcher {
		return createEventBatcher((batch) => {
			this.liveParts.applyBatch(batch);
			this.store.applyBatch(batch);
		});
	}

	#watch(server: ServerHandle): void {
		if (this.#watched === server) return;
		this.#stopWatching?.();
		this.#watched = server;
		this.#connection = undefined;
		let ready = server.getState().status === "ready";
		this.#stopWatching = server.subscribe((state) => {
			if (state.status !== "ready") this.#connection = undefined;
			const nowReady = state.status === "ready";
			// A server ready again may listen elsewhere, with a new password.
			if (nowReady && !ready) this.resyncEvents("The Kilo server is ready again");
			ready = nowReady;
		});
	}

	#watchSystem(): void {
		if (this.#stopWatchingSystem) return;
		const system = this.#system();
		if (!system) return;
		const stopResume = system.on("resume", () => this.resyncEvents("The system woke up"));
		const stopOnline = system.on("online", () => this.resyncEvents("The network is back"));
		this.#stopWatchingSystem = () => {
			stopResume();
			stopOnline();
		};
	}
}
