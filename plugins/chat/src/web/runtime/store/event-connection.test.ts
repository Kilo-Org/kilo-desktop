import { afterEach, describe, expect, it, vi } from "vitest";

import {
	CONNECT_TIMEOUT_MS,
	EventConnection,
	IDLE_TIMEOUT_MS,
	MAX_RECONNECT_DELAY_MS,
	RECONNECT_DELAY_MS,
	reconnectDelay,
	type EventStreamOpener,
} from "./event-connection";
import { normalizeEventFrame, type KiloServerEvent } from "./events";

afterEach(() => {
	vi.useRealTimers();
});

/** One stream the server holds open: frames are pushed by the test, `end` closes it. */
function stream(signal: AbortSignal) {
	const queue: unknown[] = [];
	let wake: (() => void) | undefined;
	let ended = false;
	signal.addEventListener("abort", () => {
		ended = true;
		wake?.();
	});
	const iterable: AsyncIterable<unknown> = {
		[Symbol.asyncIterator]: () => ({
			next: async () => {
				while (queue.length === 0 && !ended) {
					await new Promise<void>((resolve) => {
						wake = resolve;
					});
				}
				if (queue.length > 0) return { done: false, value: queue.shift() };
				return { done: true, value: undefined };
			},
		}),
	};
	return {
		iterable,
		push(frame: unknown) {
			queue.push(frame);
			wake?.();
		},
		end() {
			ended = true;
			wake?.();
		},
	};
}

const frame = (type: string, data: Record<string, unknown> = {}) => ({
	id: `evt_${type}`,
	type,
	data,
});

function fakeServer() {
	const streams: ReturnType<typeof stream>[] = [];
	const activity: (() => void)[] = [];
	const open = vi.fn<EventStreamOpener>(({ signal, onActivity }) => {
		const opened = stream(signal);
		streams.push(opened);
		activity.push(onActivity);
		return opened.iterable;
	});
	return { open, streams, activity, latest: () => streams.at(-1)! };
}

function connect(server: ReturnType<typeof fakeServer>) {
	const received: KiloServerEvent[] = [];
	const connection = new EventConnection({
		open: server.open,
		onEvent: (event) => received.push(event),
		pageLifecycle: false,
	});
	connection.start();
	return { connection, received };
}

describe("normalizeEventFrame", () => {
	it("reads a frame's session from its data, or its form's", () => {
		expect(normalizeEventFrame(frame("session.renamed", { sessionID: "ses_1" }))?.sessionId).toBe(
			"ses_1",
		);
		expect(
			normalizeEventFrame(frame("form.created", { form: { sessionID: "ses_2" } }))?.sessionId,
		).toBe("ses_2");
		expect(normalizeEventFrame("keepalive")).toBeNull();
	});
});

describe("EventConnection", () => {
	it("delivers frames once the stream starts with server.connected", async () => {
		const server = fakeServer();
		const { connection, received } = connect(server);
		await vi.waitFor(() => expect(server.open).toHaveBeenCalledOnce());

		server.latest().push(frame("server.connected"));
		server.latest().push(frame("session.renamed", { sessionID: "ses_1", title: "x" }));

		await vi.waitFor(() =>
			expect(received.map((event) => event.type)).toEqual(["server.connected", "session.renamed"]),
		);
		expect(connection.status).toBe("connected");
		connection.stop();
	});

	it("drops a stream that starts with anything else, and connects again", async () => {
		vi.useFakeTimers();
		const server = fakeServer();
		const { connection, received } = connect(server);
		await vi.advanceTimersByTimeAsync(0);

		server.latest().push(frame("session.renamed"));
		await vi.advanceTimersByTimeAsync(RECONNECT_DELAY_MS);

		expect(received).toEqual([]);
		expect(server.open).toHaveBeenCalledTimes(2);
		connection.stop();
	});

	it("gives up on a connect that sends nothing in time", async () => {
		vi.useFakeTimers();
		const server = fakeServer();
		const { connection } = connect(server);
		await vi.advanceTimersByTimeAsync(CONNECT_TIMEOUT_MS + RECONNECT_DELAY_MS);

		expect(server.open).toHaveBeenCalledTimes(2);
		connection.stop();
	});

	it("drops a stream gone quiet, but not one the transport reports alive", async () => {
		vi.useFakeTimers();
		const server = fakeServer();
		const { connection } = connect(server);
		await vi.advanceTimersByTimeAsync(0);
		server.latest().push(frame("server.connected"));
		await vi.advanceTimersByTimeAsync(0);

		await vi.advanceTimersByTimeAsync(IDLE_TIMEOUT_MS - 1_000);
		server.activity.at(-1)!();
		await vi.advanceTimersByTimeAsync(IDLE_TIMEOUT_MS - 1_000);
		expect(server.open).toHaveBeenCalledOnce();

		await vi.advanceTimersByTimeAsync(1_000 + RECONNECT_DELAY_MS);
		expect(server.open).toHaveBeenCalledTimes(2);
		connection.stop();
	});

	it("backs off between failed connects, up to a cap", async () => {
		vi.useFakeTimers();
		const server = fakeServer();
		server.open.mockImplementation(() => Promise.reject(new Error("refused")));
		const { connection } = connect(server);
		await vi.advanceTimersByTimeAsync(0);
		expect(server.open).toHaveBeenCalledTimes(1);

		await vi.advanceTimersByTimeAsync(RECONNECT_DELAY_MS);
		expect(server.open).toHaveBeenCalledTimes(2);
		await vi.advanceTimersByTimeAsync(RECONNECT_DELAY_MS);
		expect(server.open).toHaveBeenCalledTimes(2);
		await vi.advanceTimersByTimeAsync(RECONNECT_DELAY_MS);
		expect(server.open).toHaveBeenCalledTimes(3);
		expect(reconnectDelay(10, RECONNECT_DELAY_MS, MAX_RECONNECT_DELAY_MS)).toBe(
			MAX_RECONNECT_DELAY_MS,
		);
		connection.stop();
	});

	it("connects again at once on a resync, cutting a backoff short", async () => {
		vi.useFakeTimers();
		const server = fakeServer();
		const { connection, received } = connect(server);
		await vi.advanceTimersByTimeAsync(0);
		server.latest().push(frame("server.connected"));
		await vi.advanceTimersByTimeAsync(0);

		connection.resync("test");
		await vi.advanceTimersByTimeAsync(0);
		expect(server.open).toHaveBeenCalledTimes(2);
		server.latest().push(frame("server.connected"));
		await vi.advanceTimersByTimeAsync(0);
		expect(received.filter((event) => event.type === "server.connected")).toHaveLength(2);
		connection.stop();
	});

	it("stops reading and connecting once stopped", async () => {
		vi.useFakeTimers();
		const server = fakeServer();
		const { connection, received } = connect(server);
		await vi.advanceTimersByTimeAsync(0);
		server.latest().push(frame("server.connected"));
		await vi.advanceTimersByTimeAsync(0);

		connection.stop();
		server.latest().push(frame("session.renamed"));
		await vi.advanceTimersByTimeAsync(MAX_RECONNECT_DELAY_MS);

		expect(received.map((event) => event.type)).toEqual(["server.connected"]);
		expect(server.open).toHaveBeenCalledOnce();
		expect(connection.status).toBe("idle");
	});
});
