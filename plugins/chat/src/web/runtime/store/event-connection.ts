import { normalizeEventFrame, SERVER_CONNECTED, type KiloServerEvent } from "./events";

/*
 * The window's one subscription to the Kilo server's v2 event stream
 * (`/api/event`), kept connected for as long as it is started. Modeled on
 * Kilo's own client (`packages/client/src/solid/connection.ts`), reimplemented
 * here without Solid.
 *
 * - A connect that sends no first frame within `connectTimeoutMs` is
 *   abandoned, and the first frame must be `server.connected`: anything else
 *   is a proxy or a stale socket, not the server.
 * - Once connected, every byte the transport reports (keepalive comments
 *   included, through `onActivity`) pushes out an idle deadline; a stream
 *   silent for `idleTimeoutMs` is half-open (the machine slept, the network
 *   changed) and is dropped. The server writes a keepalive every 15 s.
 * - Reconnects back off exponentially up to `maxReconnectDelayMs`; the
 *   attempt count resets once a connection has stayed up for a reconnect
 *   delay, so a flapping server never spins.
 * - `resync` drops the live request and reconnects at once, cutting any
 *   backoff short: the window's network coming back, the page shown again
 *   after the stream went quiet for `foregroundIdleMs`, the system waking and
 *   the server becoming ready again all call it. Every (re)connect delivers
 *   `server.connected`, which is what makes the store read again what it may
 *   have missed: the stream replays nothing.
 */

/** Opens the server's v2 event stream until `signal` aborts. */
export type EventStreamOpener = (options: {
	readonly signal: AbortSignal;
	readonly onActivity: () => void;
}) => Promise<AsyncIterable<unknown>> | AsyncIterable<unknown>;

export type EventConnectionStatus = "idle" | "connecting" | "connected" | "reconnecting";

export interface EventConnectionOptions {
	readonly open: EventStreamOpener;
	/** Every frame the stream delivers, `server.connected` included. */
	readonly onEvent: (event: KiloServerEvent) => void;
	readonly connectTimeoutMs?: number;
	readonly idleTimeoutMs?: number;
	readonly reconnectDelayMs?: number;
	readonly maxReconnectDelayMs?: number;
	readonly foregroundIdleMs?: number;
	/** Listen to the window's `online` and `visibilitychange` (default: when there is a window). */
	readonly pageLifecycle?: boolean;
}

export const CONNECT_TIMEOUT_MS = 2_000;
export const IDLE_TIMEOUT_MS = 45_000;
export const RECONNECT_DELAY_MS = 1_000;
export const MAX_RECONNECT_DELAY_MS = 30_000;
export const FOREGROUND_IDLE_MS = 20_000;

/** The backoff before reconnect attempt `attempt` (1-based). */
export const reconnectDelay = (attempt: number, base: number, max: number): number =>
	Math.min(base * 2 ** Math.max(0, attempt - 1), max);

export class EventConnection {
	readonly #options: EventConnectionOptions;
	readonly #connectTimeoutMs: number;
	readonly #idleTimeoutMs: number;
	readonly #reconnectDelayMs: number;
	readonly #maxReconnectDelayMs: number;
	readonly #foregroundIdleMs: number;
	#status: EventConnectionStatus = "idle";
	#generation = 0;
	#request: AbortController | undefined;
	#wake: (() => void) | undefined;
	#forced = false;
	#lastActivity = 0;
	#stopPageLifecycle: (() => void) | undefined;
	readonly #statusListeners = new Set<(status: EventConnectionStatus) => void>();

	constructor(options: EventConnectionOptions) {
		this.#options = options;
		this.#connectTimeoutMs = options.connectTimeoutMs ?? CONNECT_TIMEOUT_MS;
		this.#idleTimeoutMs = options.idleTimeoutMs ?? IDLE_TIMEOUT_MS;
		this.#reconnectDelayMs = options.reconnectDelayMs ?? RECONNECT_DELAY_MS;
		this.#maxReconnectDelayMs = options.maxReconnectDelayMs ?? MAX_RECONNECT_DELAY_MS;
		this.#foregroundIdleMs = options.foregroundIdleMs ?? FOREGROUND_IDLE_MS;
	}

	get status(): EventConnectionStatus {
		return this.#status;
	}

	onStatus(listener: (status: EventConnectionStatus) => void): () => void {
		this.#statusListeners.add(listener);
		return () => this.#statusListeners.delete(listener);
	}

	/** Connects, and keeps reconnecting until `stop`. Idempotent. */
	start(): void {
		if (this.#status !== "idle") return;
		const generation = ++this.#generation;
		this.#setStatus("connecting");
		this.#listenToPage();
		void this.#run(generation);
	}

	stop(): void {
		if (this.#status === "idle") return;
		this.#generation += 1;
		this.#request?.abort();
		this.#request = undefined;
		this.#wake?.();
		this.#stopPageLifecycle?.();
		this.#stopPageLifecycle = undefined;
		this.#setStatus("idle");
	}

	/**
	 * Drops the live request and connects again now, without backing off; a
	 * connection waiting to retry retries at once.
	 */
	resync(_reason: string): void {
		if (this.#status === "idle") return;
		this.#forced = true;
		this.#request?.abort();
		this.#wake?.();
	}

	#setStatus(status: EventConnectionStatus) {
		if (this.#status === status) return;
		this.#status = status;
		for (const listener of this.#statusListeners) listener(status);
	}

	async #run(generation: number): Promise<void> {
		let attempt = 0;
		while (generation === this.#generation) {
			const connectedAt = await this.#connect(generation);
			if (generation !== this.#generation) return;
			if (connectedAt !== undefined && Date.now() - connectedAt >= this.#reconnectDelayMs) {
				attempt = 0;
			}
			attempt += 1;
			this.#setStatus("reconnecting");
			if (this.#forced) {
				this.#forced = false;
				continue;
			}
			// Each wait needs the previous attempt to have failed.
			// react-doctor-disable-next-line react-doctor/async-await-in-loop
			await this.#wait(reconnectDelay(attempt, this.#reconnectDelayMs, this.#maxReconnectDelayMs));
			this.#forced = false;
		}
	}

	/** One connection, until it ends; when it got past the handshake, the time it did. */
	async #connect(generation: number): Promise<number | undefined> {
		const request = new AbortController();
		this.#request = request;
		let connectedAt: number | undefined;
		let watchdog: ReturnType<typeof setTimeout> | undefined;
		const timeout = setTimeout(
			() => request.abort(new Error("Timed out connecting")),
			this.#connectTimeoutMs,
		);
		const touch = () => {
			this.#lastActivity = Date.now();
			if (connectedAt === undefined) return;
			clearTimeout(watchdog);
			watchdog = setTimeout(
				() => request.abort(new Error("Event stream stalled")),
				this.#idleTimeoutMs,
			);
		};
		try {
			const stream = await this.#options.open({ signal: request.signal, onActivity: touch });
			const iterator = stream[Symbol.asyncIterator]();
			const first = await iterator.next();
			if (first.done || request.signal.aborted) return undefined;
			const handshake = normalizeEventFrame(first.value);
			if (handshake?.type !== SERVER_CONNECTED) {
				console.warn("[kilo.chat] The event stream did not start with server.connected");
				return undefined;
			}
			clearTimeout(timeout);
			connectedAt = Date.now();
			touch();
			this.#setStatus("connected");
			this.#deliver(generation, handshake);
			while (!request.signal.aborted) {
				// The stream is read one frame at a time, in order.
				// react-doctor-disable-next-line react-doctor/async-await-in-loop
				const next = await iterator.next();
				if (next.done || request.signal.aborted) break;
				touch();
				const event = normalizeEventFrame(next.value);
				if (event) this.#deliver(generation, event);
			}
			return connectedAt;
		} catch (error) {
			if (!request.signal.aborted) {
				console.warn("[kilo.chat] The event stream disconnected", error);
			}
			return connectedAt;
		} finally {
			clearTimeout(timeout);
			clearTimeout(watchdog);
			request.abort();
			if (this.#request === request) this.#request = undefined;
		}
	}

	#deliver(generation: number, event: KiloServerEvent) {
		if (generation !== this.#generation) return;
		try {
			this.#options.onEvent(event);
		} catch (error) {
			console.error("[kilo.chat] An event listener threw", error);
		}
	}

	#wait(delayMs: number): Promise<void> {
		return new Promise((resolve) => {
			const done = () => {
				clearTimeout(timer);
				if (this.#wake === done) this.#wake = undefined;
				resolve();
			};
			const timer = setTimeout(done, delayMs);
			this.#wake = done;
		});
	}

	#listenToPage() {
		const enabled = this.#options.pageLifecycle ?? typeof window !== "undefined";
		if (!enabled || typeof window === "undefined" || this.#stopPageLifecycle) return;
		const online = () => this.resync("The network connection is back");
		// A page hidden while the machine slept may hold a half-open socket the
		// browser never reports; one quiet for longer than a keepalive is redone.
		const visibility = () => {
			if (document.visibilityState !== "visible") return;
			if (Date.now() - this.#lastActivity < this.#foregroundIdleMs) return;
			this.resync("The page is visible again after the event stream went quiet");
		};
		window.addEventListener("online", online);
		document.addEventListener("visibilitychange", visibility);
		this.#stopPageLifecycle = () => {
			window.removeEventListener("online", online);
			document.removeEventListener("visibilitychange", visibility);
		};
	}
}
