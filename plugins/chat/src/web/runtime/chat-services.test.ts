import { afterEach, describe, expect, it, vi } from "vitest";

import type { DomainObjectHandle } from "@kilo-desktop/kernel";
import type { KiloServer, ServerConnection } from "@kilo-desktop/plugin-core/contracts";

import { FakeKilo2Server } from "../../test/kilo2/fake-kilo2-server";
import { session, userMessage } from "../../test/kilo2/fixtures";
import { ChatServices } from "./chat-services";
import { connectionKey, KiloClients, limitReads } from "./kilo-client";
import { INITIAL_PAGE_SIZE } from "./store/chat-store";

afterEach(() => vi.unstubAllGlobals());

type ServerStatus = "ready" | "starting" | "stopped" | "error";

const connection = (password: string): ServerConnection => ({
	baseUrl: "http://127.0.0.1:4096",
	username: "kilo",
	password,
	version: "1",
	globalDirectory: "/kilo",
});

function fakeServer() {
	let status: ServerStatus = "ready";
	const listeners = new Set<(state: { status: ServerStatus }) => void>();
	const connect = vi.fn(async () => connection(`p${connect.mock.calls.length}`));
	const handle = {
		getState: () => ({ status }),
		subscribe: (listener: (state: { status: ServerStatus }) => void) => {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
		methods: { connect },
	} as unknown as DomainObjectHandle<typeof KiloServer>;
	return {
		handle,
		connect,
		setStatus(next: ServerStatus) {
			status = next;
			for (const listener of listeners) listener({ status });
		},
		listeners,
	};
}

describe("ChatServices.connection", () => {
	it("fails without kilo.agent's server", async () => {
		await expect(new ChatServices(() => null).connection()).rejects.toThrow(
			"The Kilo server isn't available.",
		);
	});

	it("connects once per server start", async () => {
		const server = fakeServer();
		const services = new ChatServices(() => server.handle);

		const first = await services.connection();
		await services.connection();
		expect(server.connect).toHaveBeenCalledOnce();

		server.setStatus("starting");
		server.setStatus("ready");
		const second = await services.connection();
		expect(server.connect).toHaveBeenCalledTimes(2);
		expect(second.password).not.toBe(first.password);
	});

	it("tries again after a failed connect", async () => {
		const server = fakeServer();
		server.connect.mockRejectedValueOnce(new Error("offline"));
		const services = new ChatServices(() => server.handle);

		await expect(services.connection()).rejects.toThrow("offline");
		await expect(services.connection()).resolves.toMatchObject({
			baseUrl: "http://127.0.0.1:4096",
		});
	});

	it("follows a new server handle and lets go when disposed", async () => {
		const first = fakeServer();
		const second = fakeServer();
		let current = first;
		const services = new ChatServices(() => current.handle);
		await services.connection();
		current = second;
		await services.connection();

		expect(first.listeners.size).toBe(0);
		services.dispose();
		expect(second.listeners.size).toBe(0);
	});
});

function servicesFor(server: FakeKilo2Server): ChatServices {
	const handle = {
		getState: () => ({ status: "ready" }),
		subscribe: () => () => {},
		methods: { connect: async () => server.connection },
	} as unknown as DomainObjectHandle<typeof KiloServer>;
	return new ChatServices(() => handle);
}

describe("ChatServices events", () => {
	it("folds the server's v2 frames into the window's chat store over one stream", async () => {
		const server = new FakeKilo2Server();
		server.addChat(session("ses_1"));
		server.install();
		const services = servicesFor(server);
		services.connectEvents();
		const release = services.store.retain("ses_1");
		await vi.waitFor(() =>
			expect(services.store.getSession("ses_1")?.status.loadState.type).toBe("ready"),
		);
		await vi.waitFor(() => expect(server.requestsTo("GET", "/api/event")).toHaveLength(1));

		server.emit("session.renamed", { title: "Renamed" }, "ses_1");

		await vi.waitFor(() => expect(services.store.getSession("ses_1")?.info?.title).toBe("Renamed"));
		expect(server.requestsTo("GET", "/api/event")).toHaveLength(1);
		release();
		services.dispose();
	});

	it("reads every held chat again after the stream reconnects", async () => {
		const server = new FakeKilo2Server();
		server.addChat(session("ses_1"));
		server.install();
		const services = servicesFor(server);
		services.connectEvents();
		const release = services.store.retain("ses_1");
		await vi.waitFor(() =>
			expect(services.store.getSession("ses_1")?.status.loadState.type).toBe("ready"),
		);
		const reads = () => server.requestsTo("GET", "/api/session/ses_1/message").length;
		await vi.waitFor(() => expect(server.requestsTo("GET", "/api/event")).toHaveLength(1));
		const before = reads();

		services.resyncEvents("test");

		await vi.waitFor(() => expect(reads()).toBeGreaterThan(before));
		release();
		services.dispose();
	});

	it("settles a permission for every chat as if its reply had arrived", async () => {
		const server = new FakeKilo2Server();
		server.addChat(session("ses_1"));
		server.install();
		const { id } = server.askPermission("ses_1", { action: "edit" });
		const services = servicesFor(server);
		const release = services.store.retain("ses_1");
		await vi.waitFor(() =>
			expect(
				Object.keys(services.store.getSession("ses_1")?.interactions.permissions.pending ?? {}),
			).toEqual([id]),
		);

		services.settlePermission(id, "ses_1");

		await vi.waitFor(() =>
			expect(services.store.getSession("ses_1")?.interactions.permissions.pending).toEqual({}),
		);
		release();
		services.dispose();
	});
});

describe("ChatServices.prefetchHistory", () => {
	it("serves a chat's prefetched history to the transcript's first read, once", async () => {
		const server = new FakeKilo2Server();
		server.addChat(session("ses_1"), [userMessage("hi")]);
		server.install();
		const services = servicesFor(server);
		const page = { sessionID: "ses_1", limit: INITIAL_PAGE_SIZE };
		// A (re)connect drops prefetched histories, so the stream connects first.
		services.connectEvents();
		await vi.waitFor(() => expect(server.requestsTo("GET", "/api/event")).toHaveLength(1));
		await vi.waitFor(() => expect(server.openStreams).toBe(1));

		services.prefetchHistory("ses_1");
		await vi.waitFor(() =>
			expect(server.requestsTo("GET", "/api/session/ses_1/message")).toHaveLength(1),
		);
		const read = await services.transcriptClient.message.list(page);
		await services.transcriptClient.message.list(page);

		expect(read.data.map((message) => message.type)).toEqual(["user"]);
		expect(server.requestsTo("GET", "/api/session/ses_1/message")).toHaveLength(2);
		services.dispose();
	});
});

describe("limitReads", () => {
	it("holds reads beyond the limit, never the event stream or writes", async () => {
		const pending: (() => void)[] = [];
		const fetch = vi.fn(
			() =>
				new Promise<Response>((resolve) => {
					pending.push(() => resolve(new Response("{}")));
				}),
		);
		const limited = limitReads(fetch as unknown as typeof globalThis.fetch, 2);

		void limited("http://kilo/api/session/a");
		void limited("http://kilo/api/session/b");
		void limited("http://kilo/api/session/c");
		void limited("http://kilo/api/event");
		void limited("http://kilo/api/session/a/prompt", { method: "POST" });
		await Promise.resolve();
		expect(fetch).toHaveBeenCalledTimes(4);

		pending.shift()!();
		await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(5));
	});
});

describe("KiloClients", () => {
	it("keeps one client per connection", () => {
		const clients = new KiloClients();
		const client = clients.for(connection("a"));
		expect(clients.for(connection("a"))).toBe(client);
		expect(clients.for(connection("b"))).not.toBe(client);
		expect(connectionKey(connection("a"))).not.toBe(connectionKey(connection("b")));
	});
});
