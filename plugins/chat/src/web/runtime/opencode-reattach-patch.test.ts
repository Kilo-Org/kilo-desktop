import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";

import { OpenCodeThreadController, type OpenCodeServerEvent } from "@assistant-ui/react-opencode";
import type { OpencodeClient } from "@opencode-ai/sdk/v2/client";
import { describe, expect, it, vi } from "vitest";

/*
 * Reattaching in the pnpm patch (plugins/chat/patches/
 * @assistant-ui__react-opencode@0.2.17.patch): a thread whose listeners all
 * left (a hidden Activity, a tab switched away) only watches whether anything
 * for it arrived. Coming back refreshes its history only if something did,
 * so showing a kept chat again doesn't fetch and rebuild its whole history.
 */

type Listener = (event: OpenCodeServerEvent) => void;

function setup() {
	const listeners = new Set<Listener>();
	const messages = vi.fn().mockResolvedValue({ data: [] });
	const status = vi.fn().mockResolvedValue({ data: {} });
	const client = {
		session: {
			get: vi.fn().mockResolvedValue({ data: { id: "ses_1" } }),
			messages,
			status,
		},
		permission: { list: vi.fn().mockResolvedValue({ data: [] }) },
		question: { list: vi.fn().mockResolvedValue({ data: [] }) },
	} as never as OpencodeClient;
	const controller = new OpenCodeThreadController(
		client,
		() => ({
			subscribe: (listener: Listener) => {
				listeners.add(listener);
				return () => listeners.delete(listener);
			},
		}),
		"ses_1",
	);
	const emit = (event: Partial<OpenCodeServerEvent>) => {
		for (const listener of [...listeners]) listener(event as OpenCodeServerEvent);
	};
	return { controller, messages, status, emit, listeners };
}

async function loadedAndDetached() {
	const context = setup();
	const unsubscribe = context.controller.subscribe(() => undefined);
	await context.controller.load();
	unsubscribe();
	context.messages.mockClear();
	context.status.mockClear();
	return context;
}

setFlagsFromString("--expose-gc");
const collectGarbage = runInNewContext("gc") as () => void;

/** Each thread reads its status as it reattaches, after asking for any history it refreshes. */
const reattached = (status: ReturnType<typeof setup>["status"], threads = 1) =>
	vi.waitFor(() => expect(status).toHaveBeenCalledTimes(threads));

describe("OpenCodeThreadController reattaching", () => {
	it("doesn't fetch the history again when nothing arrived while no one listened", async () => {
		const { controller, messages, status } = await loadedAndDetached();

		controller.subscribe(() => undefined);
		await reattached(status);

		expect(messages).not.toHaveBeenCalled();
		expect(controller.getState().loadState.type).toBe("ready");
	});

	it("refreshes the history when an event for the thread arrived while no one listened", async () => {
		const { controller, messages, status, emit } = await loadedAndDetached();

		emit({ type: "message.part.updated", sessionId: "ses_1", properties: {} } as never);
		controller.subscribe(() => undefined);
		await reattached(status);

		expect(messages).toHaveBeenCalledOnce();
	});

	it("refreshes after a stream reconnect, which may have dropped events", async () => {
		const { controller, messages, status, emit } = await loadedAndDetached();

		emit({ type: "stream.reconnected" } as never);
		controller.subscribe(() => undefined);
		await reattached(status);

		expect(messages).toHaveBeenCalledOnce();
	});

	it("ignores other threads' events, and stops watching once it knows", async () => {
		const { controller, emit, listeners } = await loadedAndDetached();

		emit({ type: "message.part.updated", sessionId: "ses_other", properties: {} } as never);
		expect(listeners.size).toBe(1);
		emit({ type: "message.part.updated", sessionId: "ses_1", properties: {} } as never);
		expect(listeners.size).toBe(0);

		controller.dispose();
		expect(listeners.size).toBe(0);
	});

	describe("a thread with a subagent", () => {
		async function withSubagent() {
			const context = setup();
			const task = {
				info: { id: "msg_1", sessionID: "ses_1", role: "assistant", time: { created: 1 } },
				parts: [
					{
						id: "prt_1",
						sessionID: "ses_1",
						messageID: "msg_1",
						type: "tool",
						callID: "call_1",
						tool: "task",
						state: { status: "completed", input: {}, metadata: { sessionId: "ses_child" } },
					},
				],
			};
			context.messages.mockImplementation(async ({ sessionID }: { sessionID: string }) => ({
				data: sessionID === "ses_1" ? [task] : [],
			}));
			const unsubscribe = context.controller.subscribe(() => undefined);
			await context.controller.load();
			await vi.waitFor(() => {
				const child = context.controller.getState().childSessionsById["ses_child"];
				expect(child?.loadState.type).toBe("ready");
			});
			context.messages.mockClear();
			context.status.mockClear();
			return { ...context, unsubscribe };
		}

		const historiesRead = (messages: ReturnType<typeof setup>["messages"]) =>
			messages.mock.calls.map(([options]) => options.sessionID);

		it("doesn't fetch either history again when hidden and shown", async () => {
			const { controller, messages, status, unsubscribe } = await withSubagent();
			unsubscribe();
			controller.dispose();

			controller.subscribe(() => undefined);
			await reattached(status, 2);

			expect(historiesRead(messages)).toEqual([]);
		});

		it.each(["ses_1", "ses_child"])(
			"refreshes only %s when only it changed while hidden",
			async (sessionId) => {
				const { controller, emit, messages, status, unsubscribe } = await withSubagent();
				unsubscribe();
				controller.dispose();
				emit({ type: "message.part.updated", sessionId, properties: {} } as never);

				controller.subscribe(() => undefined);
				await reattached(status, 2);

				expect(historiesRead(messages)).toEqual([sessionId]);
			},
		);

		it.each(["idle", "busy"])(
			"is freed once closed while %s, leaving the event stream",
			async (status) => {
				const { listeners, emit, thread } = await (async () => {
					const { controller, emit, listeners, unsubscribe } = await withSubagent();
					for (const sessionId of ["ses_1", "ses_child"]) {
						const properties = { sessionID: sessionId, status: { type: status } };
						emit({ type: "session.status", sessionId, properties } as never);
					}
					unsubscribe();
					controller.dispose();
					return { listeners, emit, thread: new WeakRef(controller) };
				})();
				expect(listeners.size).toBe(2);

				await vi.waitFor(() => {
					collectGarbage();
					// Not `toBeUndefined`: a failed assertion would hold the thread itself.
					expect(thread.deref() === undefined).toBe(true);
				});
				emit({ type: "server.heartbeat", properties: {} } as never);

				expect(listeners.size).toBe(0);
			},
		);
	});
});
