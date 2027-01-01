import {
	STREAM_RECONNECTED_EVENT_TYPE,
	type OpenCodeServerEvent,
} from "@assistant-ui/react-opencode";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { DomainObjectHandle } from "@kilo-desktop/kernel";
import type { KiloServer } from "@kilo-desktop/plugin-core/contracts";

import { FakeKiloServer } from "../../test/fake-kilo-server";
import { createChatBackend } from "./chat-backend";
import { ChatServices } from "./chat-services";

afterEach(() => vi.unstubAllGlobals());

function servicesFor(server: FakeKiloServer): ChatServices {
	const handle = {
		getState: () => ({ status: "ready" }),
		subscribe: () => () => {},
		methods: { connect: async () => server.connection },
	} as unknown as DomainObjectHandle<typeof KiloServer>;
	return new ChatServices(() => handle);
}

describe("createChatBackend", () => {
	it("warms a chat directory's MCP servers before each prompt, never inside it", async () => {
		const server = new FakeKiloServer();
		server.addChat({ id: "s1", directory: "/repo", title: "Chat" });
		server.install();
		const backend = createChatBackend({
			services: servicesFor(server),
			directoryOf: () => "/repo",
			createChat: async () => ({ id: "s1", directory: "/repo" }),
		});
		const client = backend.getSessionClient({ id: "s1", directory: "/repo" }) as unknown as {
			session: {
				get(input: object): Promise<unknown>;
				promptAsync(input: object): Promise<unknown>;
			};
		};

		await client.session.get({ sessionID: "s1" });
		await client.session.promptAsync({ sessionID: "s1", parts: [{ type: "text", text: "hi" }] });
		await client.session.promptAsync({ sessionID: "s1", parts: [{ type: "text", text: "again" }] });

		const sent = server.requests
			.filter((request) => request.directory === "/repo")
			.map((request) => `${request.method} ${request.path}`);
		expect(sent).toEqual([
			"GET /mcp",
			"GET /session/s1",
			"GET /mcp",
			"POST /session/s1/prompt_async",
			"GET /mcp",
			"POST /session/s1/prompt_async",
		]);
	});

	describe("missed turn recovery", () => {
		/** A prompted chat with `count` threads subscribed to the shared stream, past its connect resync. */
		async function promptedChat(count = 1) {
			const server = new FakeKiloServer();
			server.addChat({ id: "s1", directory: "/repo", title: "Chat" });
			server.install();
			const backend = createChatBackend({
				services: servicesFor(server),
				directoryOf: () => "/repo",
				createChat: async () => ({ id: "s1", directory: "/repo" }),
			});
			const source = backend.createEventSource();
			const received = Array.from({ length: count }, () => [] as OpenCodeServerEvent[]);
			const unsubscribes = received.map((events) =>
				source.subscribe((event) => events.push(event)),
			);
			const client = backend.getSessionClient({ id: "s1", directory: "/repo" }) as unknown as {
				session: { promptAsync(input: object): Promise<unknown> };
			};
			await client.session.promptAsync({ sessionID: "s1", parts: [{ type: "text", text: "hi" }] });
			await vi.waitFor(() => expect(countResyncs(received[0] ?? [])).toBe(1));
			for (const events of received) events.length = 0;
			return { server, source, received, unsubscribes };
		}

		const countResyncs = (events: readonly OpenCodeServerEvent[]) =>
			events.filter((event) => event.type === STREAM_RECONNECTED_EVENT_TYPE).length;

		const idle = (server: FakeKiloServer) =>
			server.emit("session.status", { sessionID: "s1", status: { type: "idle" } }, "/repo");

		const assistant = (server: FakeKiloServer, info: Record<string, unknown>): void =>
			server.emit(
				"message.updated",
				{ info: { id: "m1", sessionID: "s1", role: "assistant", ...info } },
				"/repo",
			);

		it("resyncs when a prompted turn goes idle without an assistant message", async () => {
			const { server, received, unsubscribes } = await promptedChat();

			idle(server);

			await vi.waitFor(() => expect(countResyncs(received[0] ?? [])).toBe(1));
			unsubscribes.forEach((unsubscribe) => unsubscribe());
		});

		it("broadcasts the resync to every thread, not just the first listener", async () => {
			const { server, received, unsubscribes } = await promptedChat(2);

			idle(server);

			await vi.waitFor(() => expect(countResyncs(received[1] ?? [])).toBe(1));
			expect(countResyncs(received[0] ?? [])).toBe(1);
			unsubscribes.forEach((unsubscribe) => unsubscribe());
		});

		it("does not resync when the assistant message finished before idle", async () => {
			const { server, received, unsubscribes } = await promptedChat();

			assistant(server, { finish: "stop" });
			idle(server);

			await vi.waitFor(() =>
				expect(received[0]?.some((event) => event.type === "session.status")).toBe(true),
			);
			expect(countResyncs(received[0] ?? [])).toBe(0);
			unsubscribes.forEach((unsubscribe) => unsubscribe());
		});

		it("does not resync when the server reports busy again between the final reply and idle", async () => {
			const { server, received, unsubscribes } = await promptedChat();

			assistant(server, { finish: "stop" });
			server.emit("session.status", { sessionID: "s1", status: { type: "busy" } }, "/repo");
			idle(server);

			await vi.waitFor(() =>
				expect(received[0]?.filter((event) => event.type === "session.status")).toHaveLength(2),
			);
			expect(countResyncs(received[0] ?? [])).toBe(0);
			unsubscribes.forEach((unsubscribe) => unsubscribe());
		});

		it("resyncs when a tool step hands off and the final reply is lost", async () => {
			const { server, received, unsubscribes } = await promptedChat();

			assistant(server, { finish: "tool-calls" });
			assistant(server, {});
			idle(server);

			await vi.waitFor(() => expect(countResyncs(received[0] ?? [])).toBe(1));
			unsubscribes.forEach((unsubscribe) => unsubscribe());
		});

		it("does not resync when the turn ended in an error", async () => {
			const { server, received, unsubscribes } = await promptedChat();

			assistant(server, { error: { name: "MessageAbortedError" } });
			idle(server);

			await vi.waitFor(() =>
				expect(received[0]?.some((event) => event.type === "session.status")).toBe(true),
			);
			expect(countResyncs(received[0] ?? [])).toBe(0);
			unsubscribes.forEach((unsubscribe) => unsubscribe());
		});

		it("resyncs on the legacy session.idle event", async () => {
			const { server, received, unsubscribes } = await promptedChat();

			server.emit("session.idle", { sessionID: "s1" }, "/repo");

			await vi.waitFor(() => expect(countResyncs(received[0] ?? [])).toBe(1));
			unsubscribes.forEach((unsubscribe) => unsubscribe());
		});

		it("treats finish 'unknown' and empty finish as non-terminal steps", async () => {
			const { server, received, unsubscribes } = await promptedChat();

			assistant(server, { finish: "unknown" });
			idle(server);

			await vi.waitFor(() => expect(countResyncs(received[0] ?? [])).toBe(1));
			received[0]!.length = 0;

			server.emit("session.status", { sessionID: "s1", status: { type: "busy" } }, "/repo");
			assistant(server, { finish: "" });
			idle(server);

			await vi.waitFor(() => expect(countResyncs(received[0] ?? [])).toBe(1));
			unsubscribes.forEach((unsubscribe) => unsubscribe());
		});

		it("does not re-arm on late cleanup parts after idle or after session.error", async () => {
			const { server, received, unsubscribes } = await promptedChat();

			assistant(server, { finish: "stop" });
			idle(server);
			await vi.waitFor(() =>
				expect(received[0]?.some((event) => event.type === "session.status")).toBe(true),
			);
			received[0]!.length = 0;

			server.emit(
				"message.part.updated",
				{ part: { id: "p1", sessionID: "s1", messageID: "m1", type: "text", text: "tail" } },
				"/repo",
			);
			idle(server);
			await vi.waitFor(() =>
				expect(received[0]?.some((event) => event.type === "session.status")).toBe(true),
			);
			expect(countResyncs(received[0] ?? [])).toBe(0);
			received[0]!.length = 0;

			server.emit("session.status", { sessionID: "s1", status: { type: "busy" } }, "/repo");
			server.emit(
				"session.error",
				{ sessionID: "s1", error: { name: "ApiError", data: { message: "boom" } } },
				"/repo",
			);
			idle(server);
			await vi.waitFor(() =>
				expect(received[0]?.some((event) => event.type === "session.error")).toBe(true),
			);
			await vi.waitFor(() =>
				expect(
					received[0]?.some(
						(event) =>
							event.type === "session.status" &&
							(event.properties.status as { type?: unknown } | undefined)?.type === "idle",
					),
				).toBe(true),
			);
			expect(countResyncs(received[0] ?? [])).toBe(0);
			unsubscribes.forEach((unsubscribe) => unsubscribe());
		});

		it("ignores unrelated sessions on the window-wide stream and tracks owned child sessions", async () => {
			const { server, received, unsubscribes } = await promptedChat();

			server.emit("session.status", { sessionID: "other", status: { type: "busy" } }, "/repo");
			server.emit("session.status", { sessionID: "other", status: { type: "idle" } }, "/repo");
			await vi.waitFor(() =>
				expect(
					received[0]?.some(
						(event) =>
							event.sessionId === "other" &&
							event.type === "session.status" &&
							(event.properties.status as { type?: unknown } | undefined)?.type === "idle",
					),
				).toBe(true),
			);
			expect(countResyncs(received[0] ?? [])).toBe(0);
			received[0]!.length = 0;

			server.emit(
				"session.created",
				{ info: { id: "s1-child", parentID: "s1", directory: "/repo" } },
				"/repo",
			);
			server.emit("session.status", { sessionID: "s1-child", status: { type: "busy" } }, "/repo");
			server.emit("session.status", { sessionID: "s1-child", status: { type: "idle" } }, "/repo");
			await vi.waitFor(() => expect(countResyncs(received[0] ?? [])).toBe(1));
			received[0]!.length = 0;

			server.emit("session.deleted", { info: { id: "s1-child" } }, "/repo");
			server.emit("session.status", { sessionID: "s1-child", status: { type: "busy" } }, "/repo");
			server.emit("session.status", { sessionID: "s1-child", status: { type: "idle" } }, "/repo");
			await vi.waitFor(() =>
				expect(
					received[0]?.some(
						(event) =>
							event.sessionId === "s1-child" &&
							event.type === "session.status" &&
							(event.properties.status as { type?: unknown } | undefined)?.type === "idle",
					),
				).toBe(true),
			);
			expect(countResyncs(received[0] ?? [])).toBe(0);
			unsubscribes.forEach((unsubscribe) => unsubscribe());
		});

		it("preserves per-subscriber pending-prompt replay for later subscribers", async () => {
			const { server, source, received, unsubscribes } = await promptedChat();
			server.askPermission("s1", { id: "perm-1", permission: "bash" });
			await vi.waitFor(() =>
				expect(
					received[0]?.some(
						(event) => event.type === "permission.asked" && event.properties.id === "perm-1",
					),
				).toBe(true),
			);
			received[0]!.length = 0;

			const second: OpenCodeServerEvent[] = [];
			const unsubSecond = source.subscribe((event) => second.push(event));

			await vi.waitFor(() =>
				expect(
					second.some(
						(event) => event.type === "permission.asked" && event.properties.id === "perm-1",
					),
				).toBe(true),
			);
			expect(
				received[0]?.some(
					(event) => event.type === "permission.asked" && event.properties.id === "perm-1",
				),
			).toBe(false);
			unsubSecond();
			unsubscribes.forEach((unsubscribe) => unsubscribe());
		});

		it("isolates throwing listeners and skips resync for listeners that unsubscribe on idle", async () => {
			const { server, source, received, unsubscribes } = await promptedChat();
			const logError = vi.spyOn(console, "error").mockImplementation(() => {});
			const unsubThrowing = source.subscribe(() => {
				throw new Error("boom");
			});
			const detached: OpenCodeServerEvent[] = [];
			const unsubDetached = source.subscribe((event) => {
				detached.push(event);
				if (event.type === "session.status") unsubDetached();
			});

			idle(server);

			await vi.waitFor(() => expect(countResyncs(received[0] ?? [])).toBe(1));
			expect(countResyncs(detached)).toBe(0);
			logError.mockRestore();
			unsubThrowing();
			unsubDetached();
			unsubscribes.forEach((unsubscribe) => unsubscribe());
		});
	});
});
