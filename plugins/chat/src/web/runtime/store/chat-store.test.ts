import type { SessionMessagesResponse } from "@kilocode/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
	BACKGROUND_DELAY_MS,
	BACKGROUND_PAGE_SIZE,
	BRIDGE_PAGE_LIMITS,
	ChatStore,
	INITIAL_PAGE_SIZE,
	OLDER_PAGE_SIZE,
	SEQUENCE_HANDOFF_MS,
	SETTLE_MS,
} from "./chat-store";
import type { Transcript } from "./kilo-transcript";
import {
	assistant,
	createDeferred,
	createFakeClient,
	messagePage,
	permissionRequest,
	runningTool,
	serverConnected,
	serverEvent,
	SESSION_ID,
	settleMicrotasks,
	streamingAssistant,
	subagentTool,
	text,
	user,
	type FakeClient,
} from "./test-fixtures";
import type { KiloPromptSender } from "./types";

afterEach(() => {
	vi.useRealTimers();
});

/** A transcript of `count` alternating prompts and answers, `msg_000…` up. */
const longTranscript = (count: number, from = 0): Transcript =>
	Array.from({ length: count }, (_, index) => {
		const id = `msg_${String(from + index).padStart(4, "0")}`;
		return (from + index) % 2 === 0 ? user(id) : assistant(id, [text(`answer ${from + index}`)]);
	});

async function loadedStore(transcript: Transcript = [user("msg_1"), assistant("msg_2")]) {
	const fake = createFakeClient();
	fake.transcripts.set(SESSION_ID, transcript);
	const store = new ChatStore({
		client: fake.client,
		onError: () => undefined,
		backgroundReads: false,
	});
	const release = store.retain(SESSION_ID);
	await vi.waitFor(() => expect(store.getSession(SESSION_ID)?.status.loadState.type).toBe("ready"));
	return { fake, store, release };
}

const ids = (store: ChatStore, sessionId = SESSION_ID) =>
	store.getSession(sessionId)?.messages.map((message) => message.id) ?? [];

const textOf = (store: ChatStore, messageId: string) => {
	const message = store.getSession(SESSION_ID)?.messages.find((item) => item.id === messageId);
	return message?.type === "assistant"
		? message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("|")
		: undefined;
};

const stepStarted = (assistantMessageID: string) =>
	serverEvent("session.step.started", {
		assistantMessageID,
		agent: "code",
		model: { providerID: "acme", id: "fast-1" },
		started: 1,
	});

const listLimits = (fake: FakeClient) => fake.message.list.mock.calls.map(([input]) => input.limit);

describe("ChatStore batches", () => {
	it("commits a batch once and notifies each session's subscribers once", async () => {
		const { store } = await loadedStore([user("msg_1"), streamingAssistant("msg_2", [text("")])]);
		const listener = vi.fn();
		store.subscribe(SESSION_ID, listener);
		const before = store.getSession(SESSION_ID);

		store.applyBatch([
			serverEvent("session.text.delta", { assistantMessageID: "msg_2", delta: "Hel" }),
			serverEvent("session.text.delta", { assistantMessageID: "msg_2", delta: "lo" }),
			serverEvent("session.renamed", { title: "Greeting" }),
			serverEvent("session.execution.started"),
		]);

		expect(listener).toHaveBeenCalledOnce();
		const after = store.getSession(SESSION_ID)!;
		expect(after).not.toBe(before);
		expect(textOf(store, "msg_2")).toBe("Hello");
		expect(after.info?.title).toBe("Greeting");
		expect(after.status.running).toBe(true);
		expect(after.messages[0]).toBe(before?.messages[0]);
	});

	it("keeps the message index in step with the messages", async () => {
		const { store } = await loadedStore();

		store.applyBatch([
			serverEvent("session.inbox.enqueued", {
				inboxID: "msg_3",
				item: { type: "user", payload: { text: "next" } },
			}),
			stepStarted("msg_4"),
			serverEvent("session.inbox.cancelled", { inboxID: "msg_3" }),
		]);

		const session = store.getSession(SESSION_ID)!;
		expect(ids(store)).toEqual(["msg_1", "msg_2", "msg_4"]);
		expect([...session.messageIndex]).toEqual([
			["msg_1", 0],
			["msg_2", 1],
			["msg_4", 2],
		]);
	});

	it("drops events for sessions it doesn't hold", async () => {
		const { store } = await loadedStore();

		store.applyBatch([serverEvent("session.renamed", { sessionID: "ses_other", title: "x" })]);

		expect(store.getSession("ses_other")).toBeUndefined();
	});

	it("notifies a tree subscriber once when a session below it changes", async () => {
		const fake = createFakeClient();
		fake.transcripts.set(SESSION_ID, [
			user("msg_1"),
			assistant("msg_2", [subagentTool("call_1", "ses_child")]),
		]);
		fake.transcripts.set("ses_child", [user("msg_c1")]);
		const store = new ChatStore({ client: fake.client, backgroundReads: false });
		store.retain(SESSION_ID);
		await vi.waitFor(() =>
			expect(store.getSession("ses_child")?.status.loadState.type).toBe("ready"),
		);
		const tree = vi.fn();
		store.subscribeTree(SESSION_ID, tree);

		store.applyBatch([
			serverEvent("session.renamed", { sessionID: "ses_child", title: "a" }),
			serverEvent("session.renamed", { sessionID: "ses_child", title: "b" }),
		]);

		expect(tree).toHaveBeenCalledOnce();
		expect(store.getSession("ses_child")?.parentSessionId).toBe(SESSION_ID);
	});

	it("reads a session again when a tool is left running after its run ended", async () => {
		const { store, fake } = await loadedStore([
			user("msg_1"),
			assistant("msg_2", [runningTool("call_1", "bash")]),
		]);
		vi.useFakeTimers();
		fake.message.list.mockClear();

		store.applyBatch([serverEvent("session.execution.succeeded")]);
		await vi.advanceTimersByTimeAsync(SETTLE_MS);

		expect(fake.message.list).toHaveBeenCalledOnce();
	});
});

describe("ChatStore snapshots", () => {
	it("folds what arrived while the snapshot was read over it", async () => {
		const fake = createFakeClient();
		fake.transcripts.set(SESSION_ID, [user("msg_1")]);
		const page = createDeferred<SessionMessagesResponse>();
		fake.message.list.mockReturnValueOnce(page.promise);
		const store = new ChatStore({ client: fake.client, backgroundReads: false });
		store.retain(SESSION_ID);
		await settleMicrotasks();

		store.applyBatch([
			serverEvent("session.execution.started"),
			stepStarted("msg_2"),
			serverEvent("session.text.started", { assistantMessageID: "msg_2", ordinal: 0 }),
			serverEvent("session.text.delta", { assistantMessageID: "msg_2", ordinal: 0, delta: "Hi" }),
		]);
		// The snapshot was taken before the step started; the server says it isn't running.
		page.resolve(messagePage([user("msg_1")], {}));
		await vi.waitFor(() =>
			expect(store.getSession(SESSION_ID)?.status.loadState.type).toBe("ready"),
		);

		expect(ids(store)).toEqual(["msg_1", "msg_2"]);
		expect(store.getSession(SESSION_ID)?.status.running).toBe(true);
		// The delta arrived before the read, which `LiveParts` would have filled in.
		expect(textOf(store, "msg_2")).toBe("");
	});

	it("doesn't fold twice what the snapshot already holds", async () => {
		const fake = createFakeClient();
		const page = createDeferred<SessionMessagesResponse>();
		fake.message.list.mockReturnValueOnce(page.promise);
		const store = new ChatStore({ client: fake.client, backgroundReads: false });
		store.retain(SESSION_ID);
		await settleMicrotasks();

		store.applyBatch([
			stepStarted("msg_2"),
			serverEvent("session.text.started", { assistantMessageID: "msg_2", ordinal: 0 }),
			serverEvent("session.tool.input.started", {
				assistantMessageID: "msg_2",
				id: "call_1",
				name: "bash",
			}),
			serverEvent("session.tool.called", { assistantMessageID: "msg_2", id: "call_1", input: {} }),
			serverEvent("session.tool.success", {
				assistantMessageID: "msg_2",
				id: "call_1",
				content: [],
			}),
		]);
		page.resolve(
			messagePage(
				[
					user("msg_1"),
					streamingAssistant("msg_2", [text("Hi"), { ...runningTool("call_1", "bash") }]),
				],
				{},
			),
		);
		await vi.waitFor(() =>
			expect(store.getSession(SESSION_ID)?.status.loadState.type).toBe("ready"),
		);

		const step = store.getSession(SESSION_ID)!.messages[1]!;
		expect(step.type === "assistant" && step.content.map((part) => part.type)).toEqual([
			"text",
			"tool",
		]);
		expect(
			step.type === "assistant" && step.content[1]?.type === "tool" && step.content[1].state.status,
		).toBe("completed");
	});

	it("opens in one page when it starts mid-turn, hiding the split tail until older history loads", async () => {
		const transcript = longTranscript(INITIAL_PAGE_SIZE + OLDER_PAGE_SIZE + 10, 1);
		const { fake, store } = await loadedStore(transcript);

		expect(listLimits(fake)).toEqual([INITIAL_PAGE_SIZE]);
		const session = store.getSession(SESSION_ID)!;
		expect(session.messages).toHaveLength(INITIAL_PAGE_SIZE);
		expect(session.hiddenCount).toBe(1);
		expect(session.messages[session.hiddenCount]?.type).toBe("user");
		expect(session.status.olderHistory.type).toBe("available");

		await store.loadMore(SESSION_ID);
		const afterLoadMore = store.getSession(SESSION_ID)!;
		expect(listLimits(fake)).toEqual([INITIAL_PAGE_SIZE, OLDER_PAGE_SIZE]);
		expect(afterLoadMore.messages).toHaveLength(INITIAL_PAGE_SIZE + OLDER_PAGE_SIZE);
		expect(afterLoadMore.hiddenCount).toBe(0);
	});

	it("reads one older page upfront when the whole newest page belongs to a single turn", async () => {
		const transcript: Transcript = [
			user("msg_prompt"),
			...Array.from({ length: INITIAL_PAGE_SIZE + 5 }, (_, index) =>
				assistant(`msg_step_${index}`, [text(`step ${index}`)]),
			),
		];
		const { fake, store } = await loadedStore(transcript);

		expect(listLimits(fake)).toEqual([INITIAL_PAGE_SIZE, OLDER_PAGE_SIZE]);
		expect(store.getSession(SESSION_ID)?.messages[0]?.id).toBe("msg_prompt");
		expect(store.getSession(SESSION_ID)?.hiddenCount).toBe(0);
	});

	it("loads older pages only when asked", async () => {
		const transcript = longTranscript(120);
		const { fake, store } = await loadedStore(transcript);
		expect(listLimits(fake)).toEqual([INITIAL_PAGE_SIZE]);

		await store.loadMore(SESSION_ID);

		expect(ids(store)).toHaveLength(INITIAL_PAGE_SIZE + OLDER_PAGE_SIZE);
		expect(ids(store)[0]).toBe("msg_0020");
		await store.loadMore(SESSION_ID);
		expect(ids(store)).toHaveLength(120);
		expect(store.getSession(SESSION_ID)?.status.olderHistory.type).toBe("complete");
	});

	it("loads up to a staged revert's boundary", async () => {
		const transcript = longTranscript(200);
		const fake = createFakeClient();
		fake.transcripts.set(SESSION_ID, transcript);
		fake.sessions.set(SESSION_ID, {
			...(await fake.client.session.get({ sessionID: SESSION_ID })),
			revert: { messageID: "msg_0100" },
		});
		const store = new ChatStore({ client: fake.client, backgroundReads: false });
		store.retain(SESSION_ID);

		await vi.waitFor(() => expect(ids(store)).toContain("msg_0100"));
		expect(ids(store).at(-1)).toBe("msg_0199");
	});

	it("is ready at once for a session the window just created", async () => {
		const fake = createFakeClient();
		const store = new ChatStore({ client: fake.client, backgroundReads: false });

		store.registerCreated("ses_new");
		store.retain("ses_new");
		await settleMicrotasks();

		expect(store.getSession("ses_new")?.status.loadState.type).toBe("ready");
		expect(fake.message.list).not.toHaveBeenCalled();
	});
});

describe("ChatStore background history", () => {
	async function shownStore(transcript: Transcript) {
		const fake = createFakeClient();
		fake.transcripts.set(SESSION_ID, transcript);
		const store = new ChatStore({ client: fake.client });
		const release = store.retain(SESSION_ID);
		await vi.waitFor(() =>
			expect(store.getSession(SESSION_ID)?.status.loadState.type).toBe("ready"),
		);
		return { fake, store, release };
	}

	const shownIds = (store: ChatStore) => {
		const session = store.getSession(SESSION_ID)!;
		return session.messages.slice(session.hiddenCount).map((message) => message.id);
	};

	it("reads the whole history after the first screen, hidden from the transcript", async () => {
		const { fake, store } = await shownStore(longTranscript(500));
		expect(listLimits(fake)).toEqual([INITIAL_PAGE_SIZE]);

		await vi.waitFor(() =>
			expect(store.getSession(SESSION_ID)?.status.olderHistory.type).toBe("complete"),
		);

		expect(listLimits(fake)).toEqual([
			INITIAL_PAGE_SIZE,
			BACKGROUND_PAGE_SIZE,
			BACKGROUND_PAGE_SIZE,
			BACKGROUND_PAGE_SIZE,
		]);
		expect(ids(store)).toHaveLength(500);
		expect(shownIds(store)).toEqual(longTranscript(50, 450).map((message) => message.id));
	});

	it("waits a moment before reading, and stops once no pane shows the session", async () => {
		vi.useFakeTimers();
		const fake = createFakeClient();
		fake.transcripts.set(SESSION_ID, longTranscript(1000));
		const store = new ChatStore({ client: fake.client });
		const release = store.retain(SESSION_ID);
		await vi.advanceTimersByTimeAsync(0);
		expect(listLimits(fake)).toEqual([INITIAL_PAGE_SIZE]);

		release();
		await vi.advanceTimersByTimeAsync(BACKGROUND_DELAY_MS);

		expect(listLimits(fake)).toEqual([INITIAL_PAGE_SIZE]);
	});

	it("shows hidden messages a page at a time, without reading, never splitting a turn", async () => {
		const { fake, store } = await shownStore(longTranscript(300));
		await vi.waitFor(() =>
			expect(store.getSession(SESSION_ID)?.status.olderHistory.type).toBe("complete"),
		);
		fake.message.list.mockClear();

		await store.loadMore(SESSION_ID);

		expect(fake.message.list).not.toHaveBeenCalled();
		expect(shownIds(store)[0]).toBe("msg_0200");
		expect(
			store.getSession(SESSION_ID)?.messages[store.getSession(SESSION_ID)!.hiddenCount]?.type,
		).toBe("user");
	});

	it("shows the history down to a turn the map jumps to", async () => {
		const { store } = await shownStore(longTranscript(300));
		await vi.waitFor(() => expect(store.getSession(SESSION_ID)?.hiddenCount).toBe(250));

		store.reveal(SESSION_ID, "msg_0011");

		expect(shownIds(store)[0]).toBe("msg_0010");
		store.revealAll(SESSION_ID);
		expect(store.getSession(SESSION_ID)?.hiddenCount).toBe(0);
	});

	it("loads only the shown turns' subagent sessions", async () => {
		const fake = createFakeClient();
		fake.transcripts.set(SESSION_ID, [
			user("msg_0000"),
			assistant("msg_0001", [subagentTool("call_old", "ses_old")]),
			...longTranscript(60, 2),
		]);
		const store = new ChatStore({ client: fake.client });
		store.retain(SESSION_ID);
		await vi.waitFor(() => expect(store.getSession(SESSION_ID)?.hiddenCount).toBe(12));

		expect(store.getSession("ses_old")).toBeUndefined();
		store.revealAll(SESSION_ID);
		await vi.waitFor(() =>
			expect(store.getSession("ses_old")?.status.loadState.type).toBe("ready"),
		);
	});
});

describe("ChatStore reconnects", () => {
	it("bridges a short gap, keeping the older pages the reader loaded", async () => {
		const { fake, store } = await loadedStore(longTranscript(150));
		await store.loadMore(SESSION_ID);
		expect(ids(store)[0]).toBe("msg_0050");
		fake.transcripts.set(SESSION_ID, longTranscript(180));
		fake.message.list.mockClear();

		store.applyBatch([serverConnected()]);
		await vi.waitFor(() => expect(ids(store).at(-1)).toBe("msg_0179"));

		expect(listLimits(fake)).toEqual([INITIAL_PAGE_SIZE]);
		expect(ids(store)[0]).toBe("msg_0050");
		expect(ids(store)).toEqual(longTranscript(130, 50).map((message) => message.id));
		expect(store.getSession(SESSION_ID)?.status.olderHistory).toMatchObject({ type: "available" });
	});

	it("reads growing older pages to close a longer gap", async () => {
		const { fake, store } = await loadedStore(longTranscript(100));
		fake.transcripts.set(SESSION_ID, longTranscript(150));
		fake.message.list.mockClear();

		store.applyBatch([serverConnected()]);
		await vi.waitFor(() => expect(ids(store).at(-1)).toBe("msg_0149"));

		expect(listLimits(fake)).toEqual([INITIAL_PAGE_SIZE, BRIDGE_PAGE_LIMITS[0]]);
		expect(ids(store)).toEqual(longTranscript(100, 50).map((message) => message.id));
	});

	it("starts over from the newest page after a gap too long to bridge", async () => {
		const { fake, store } = await loadedStore(longTranscript(60));
		fake.transcripts.set(SESSION_ID, longTranscript(600));
		fake.message.list.mockClear();

		store.applyBatch([serverConnected()]);
		await vi.waitFor(() => expect(ids(store).at(-1)).toBe("msg_0599"));

		expect(listLimits(fake)).toEqual([INITIAL_PAGE_SIZE, ...BRIDGE_PAGE_LIMITS]);
		expect(ids(store)[0]).toBe(`msg_${String(600 - INITIAL_PAGE_SIZE - 200).padStart(4, "0")}`);
	});

	it("reads again the kept messages that were still running", async () => {
		const transcript = longTranscript(50);
		const running = streamingAssistant("msg_0005", [text("partial")]);
		const { fake, store } = await loadedStore(transcript.with(5, running));
		const done = assistant("msg_0005", [text("partial and done")]);
		fake.transcripts.set(SESSION_ID, [...transcript.with(5, done), ...longTranscript(10, 50)]);

		store.applyBatch([serverConnected()]);
		await vi.waitFor(() => expect(ids(store).at(-1)).toBe("msg_0059"));

		expect(fake.session.message.get).toHaveBeenCalledWith({
			sessionID: SESSION_ID,
			messageID: "msg_0005",
		});
		expect(ids(store)).toHaveLength(60);
		expect(textOf(store, "msg_0005")).toBe("partial and done");
	});

	it("reads every held session's permissions and forms again, child sessions' too", async () => {
		const fake = createFakeClient();
		fake.transcripts.set(SESSION_ID, [
			user("msg_1"),
			assistant("msg_2", [subagentTool("call_1", "ses_child")]),
		]);
		const store = new ChatStore({ client: fake.client, backgroundReads: false });
		store.retain(SESSION_ID);
		await vi.waitFor(() =>
			expect(store.getSession("ses_child")?.status.loadState.type).toBe("ready"),
		);
		fake.permissions.set("ses_child", [permissionRequest("per_1", { sessionID: "ses_child" })]);
		fake.permission.list.mockClear();

		store.applyBatch([serverConnected()]);
		await vi.waitFor(() =>
			expect(
				Object.keys(store.getSession("ses_child")?.interactions.permissions.pending ?? {}),
			).toEqual(["per_1"]),
		);

		expect(fake.permission.list.mock.calls.map(([input]) => input.sessionID).sort()).toEqual([
			SESSION_ID,
			"ses_child",
		]);
	});
});

describe("ChatStore retention", () => {
	it("keeps the sessions shown and the three roots viewed last, evicting the rest", async () => {
		const fake = createFakeClient();
		const store = new ChatStore({ client: fake.client, backgroundReads: false });
		const sessions = ["ses_a", "ses_b", "ses_c", "ses_d", "ses_e"];
		const shown = store.retain("ses_shown");
		for (const sessionId of sessions) store.retain(sessionId)();
		await settleMicrotasks();

		expect(store.sessionIds().sort()).toEqual(["ses_c", "ses_d", "ses_e", "ses_shown"]);

		store.applyBatch([serverEvent("session.renamed", { sessionID: "ses_a", title: "late" })]);
		expect(store.getSession("ses_a")).toBeUndefined();
		shown();
	});

	it("keeps a root's subagent sessions with it", async () => {
		const fake = createFakeClient();
		fake.transcripts.set(SESSION_ID, [
			user("msg_1"),
			assistant("msg_2", [subagentTool("call_1", "ses_child")]),
		]);
		const store = new ChatStore({ client: fake.client, backgroundReads: false });
		const release = store.retain(SESSION_ID);
		await vi.waitFor(() => expect(store.getSession("ses_child")).toBeDefined());

		for (const sessionId of ["ses_b", "ses_c", "ses_d"]) store.retain(sessionId)();
		expect(store.getSession("ses_child")).toBeDefined();

		release();
		store.retain("ses_e")();
		expect(store.getSession(SESSION_ID)).toBeUndefined();
		expect(store.getSession("ses_child")).toBeUndefined();
	});

	it("prefetches a session into the store without evicting recent roots and bounds prefetches", async () => {
		const fake = createFakeClient();
		fake.transcripts.set("ses_p1", [user("msg_1", "prefetched")]);
		const store = new ChatStore({ client: fake.client, backgroundReads: false });
		for (const id of ["ses_r1", "ses_r2", "ses_r3"]) store.retain(id)();
		await settleMicrotasks();

		await store.prefetch("ses_p1");
		expect(store.getSession("ses_p1")?.status.loadState.type).toBe("ready");
		expect(ids(store, "ses_p1")).toEqual(["msg_1"]);
		expect(store.getSession("ses_r1")).toBeDefined();
		expect(store.getSession("ses_r2")).toBeDefined();
		expect(store.getSession("ses_r3")).toBeDefined();

		for (const id of ["ses_p2", "ses_p3", "ses_p4", "ses_p5"]) await store.prefetch(id);
		expect(store.getSession("ses_p1")).toBeUndefined();
		expect(store.getSession("ses_p5")?.status.loadState.type).toBe("ready");
		expect(store.getSession("ses_r1")).toBeDefined();

		// First connect keeps cold-startup prefetches; a subsequent reconnect drops idle prefetches.
		store.applyBatch([serverConnected()]);
		expect(store.getSession("ses_p5")).toBeDefined();
		await store.prefetch("ses_p5");
		store.applyBatch([serverConnected()]);
		expect(store.getSession("ses_p5")).toBeUndefined();
		expect(store.getSession("ses_r1")).toBeDefined();
	});
});

describe("ChatStore outbox", () => {
	const promptSender =
		(fake: FakeClient): KiloPromptSender =>
		async (prompt, departed) => {
			departed("prompt");
			await fake.client.session.prompt({
				sessionID: prompt.sessionId,
				id: prompt.messageId,
				text: "x",
			});
		};

	it("shows a prompt until the server admits it under its client id", async () => {
		const { fake, store } = await loadedStore();

		const sent = store.send(SESSION_ID, [{ type: "text", text: "hi" }], {}, promptSender(fake));
		const [pending] = store.getSession(SESSION_ID)!.outbox;
		expect(pending).toMatchObject({ kind: "prompt", status: "pending" });
		await sent;
		expect(fake.session.prompt).toHaveBeenCalledWith(
			expect.objectContaining({ id: pending!.clientId }),
		);

		store.applyBatch([
			serverEvent("session.inbox.enqueued", {
				inboxID: pending!.clientId,
				item: { type: "user", payload: { text: "hi" } },
			}),
		]);

		expect(store.getSession(SESSION_ID)?.outbox).toEqual([]);
		expect(ids(store).at(-1)).toBe(pending!.clientId);
	});

	it("marks a prompt that failed to send as failed", async () => {
		const { fake, store } = await loadedStore();
		fake.session.prompt.mockRejectedValueOnce(new Error("busy"));

		await expect(
			store.send(SESSION_ID, [{ type: "text", text: "hi" }], {}, promptSender(fake)),
		).rejects.toThrow("busy");

		expect(store.getSession(SESSION_ID)?.outbox).toMatchObject([{ status: "failed" }]);
		expect(store.getSession(SESSION_ID)?.status.runState.type).toBe("error");
	});

	it("admits a /command by the next prompt its session's inbox takes", async () => {
		const { store } = await loadedStore();
		const command = createDeferred<void>();
		const sender: KiloPromptSender = async (_prompt, departed) => {
			departed("command");
			await command.promise;
		};

		const sent = store.send(SESSION_ID, [{ type: "text", text: "/init" }], {}, sender);
		await settleMicrotasks();
		expect(store.getSession(SESSION_ID)?.outbox).toMatchObject([{ kind: "command" }]);

		store.applyBatch([
			serverEvent("session.inbox.enqueued", {
				inboxID: "msg_server",
				item: { type: "user", payload: { text: "Initialize the project" } },
			}),
		]);

		expect(store.getSession(SESSION_ID)?.outbox).toEqual([]);
		expect(ids(store).at(-1)).toBe("msg_server");
		command.resolve();
		await sent;
	});

	it("rolls back a /command or compaction that failed", async () => {
		const { fake, store } = await loadedStore();
		fake.session.compact.mockRejectedValueOnce(new Error("no"));
		const failing: KiloPromptSender = async (_prompt, departed) => {
			departed("command");
			throw new Error("unknown command");
		};

		await expect(store.send(SESSION_ID, [], {}, failing)).rejects.toThrow("unknown command");
		await expect(store.compact(SESSION_ID)).rejects.toThrow("no");

		expect(store.getSession(SESSION_ID)?.outbox).toEqual([]);
	});

	it("sends a session's prompts in order, each once the one before it left", async () => {
		const { store } = await loadedStore();
		const first = createDeferred<void>();
		const order: string[] = [];
		const sender =
			(name: string, gate?: Promise<void>): KiloPromptSender =>
			async (_prompt, departed) => {
				order.push(`${name} leaves`);
				departed("prompt");
				await gate;
				order.push(`${name} admitted`);
			};

		const one = store.send(SESSION_ID, [], {}, sender("one", first.promise));
		const two = store.send(SESSION_ID, [], {}, sender("two"));
		await settleMicrotasks();
		expect(order).toEqual(["one leaves"]);

		first.resolve();
		await Promise.all([one, two]);
		expect(order).toEqual(["one leaves", "one admitted", "two leaves", "two admitted"]);
	});

	it("lets the next send leave once a command had time to reach the server", async () => {
		const { store } = await loadedStore();
		vi.useFakeTimers();
		const order: string[] = [];
		const running = createDeferred<void>();
		const command: KiloPromptSender = async (_prompt, departed) => {
			departed("command");
			await running.promise;
		};
		const prompt: KiloPromptSender = async (_prompt, departed) => {
			order.push("prompt leaves");
			departed("prompt");
		};

		void store.send(SESSION_ID, [], {}, command);
		const after = store.send(SESSION_ID, [], {}, prompt);
		await vi.advanceTimersByTimeAsync(SEQUENCE_HANDOFF_MS - 1);
		expect(order).toEqual([]);
		await vi.advanceTimersByTimeAsync(1);
		await after;
		expect(order).toEqual(["prompt leaves"]);
		running.resolve();
	});

	it("sends a draft's first message once its session exists", async () => {
		const fake = createFakeClient();
		const store = new ChatStore({ client: fake.client, backgroundReads: false });
		const draft = store.createDraft();

		const sent = draft.hold([{ type: "text", text: "first" }], {}, promptSender(fake));
		await settleMicrotasks();
		expect(fake.session.prompt).not.toHaveBeenCalled();

		draft.created("ses_new");
		await sent;

		expect(fake.session.prompt).toHaveBeenCalledWith(
			expect.objectContaining({ sessionID: "ses_new" }),
		);
		expect(store.getSession("ses_new")?.status.loadState.type).toBe("ready");
	});

	it("drops a draft's held message when its session couldn't be created", async () => {
		const fake = createFakeClient();
		const store = new ChatStore({ client: fake.client, backgroundReads: false });
		const draft = store.createDraft();

		const sent = draft.hold([], {}, promptSender(fake));
		draft.failed(new Error("No workspace"));

		await expect(sent).rejects.toThrow("No workspace");
		expect(fake.session.prompt).not.toHaveBeenCalled();
	});
});

describe("ChatStore session actions", () => {
	it("applies a staged revert from its reply, and clears it", async () => {
		const { fake, store } = await loadedStore();

		await store.revert(SESSION_ID, "msg_2");
		expect(fake.session.revert.stage).toHaveBeenCalledWith({
			sessionID: SESSION_ID,
			messageID: "msg_2",
		});
		expect(store.getSession(SESSION_ID)?.info?.revert).toEqual({ messageID: "msg_2" });

		await store.unrevert(SESSION_ID);
		expect(store.getSession(SESSION_ID)?.info?.revert).toBeUndefined();
		expect(store.getSession(SESSION_ID)?.status.runState.type).toBe("idle");
	});

	it("resolves a permission once replied", async () => {
		const { fake, store } = await loadedStore();
		store.applyBatch([serverEvent("permission.asked", { ...permissionRequest("per_1") })]);

		await store.replyToPermission(SESSION_ID, "per_1", "always");

		expect(fake.permission.reply).toHaveBeenCalledWith({
			sessionID: SESSION_ID,
			requestID: "per_1",
			decision: "always",
		});
		expect(store.getSession(SESSION_ID)?.interactions.permissions).toMatchObject({
			pending: {},
			resolved: { per_1: { reply: "always" } },
		});
	});
});
