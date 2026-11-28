import { describe, expect, it, vi } from "vitest";

import type { DomainObjectHandle } from "@kilo-desktop/kernel";

import type { ChatQueue, PromptQueues } from "../../contracts";
import type { ComposerPrompt } from "./chat-actions";
import { createMainPromptQueue, type MainPromptQueueOptions } from "./main-prompt-queue";

type Handle = DomainObjectHandle<typeof PromptQueues>;

const EMPTY: ChatQueue = { items: [], paused: false, editing: null, sending: false };

/** A stand-in for `kilo.chat/prompt-queues` in main: its state and recorded calls. */
function fakeQueues(initial: Record<string, ChatQueue> = {}) {
	let state = { queues: initial };
	const listeners = new Set<() => void>();
	const call = vi.fn(async (_method: string, _input: unknown): Promise<unknown> => undefined);
	const method =
		(name: string, result?: unknown) =>
		async (input: unknown): Promise<unknown> => {
			await call(name, input);
			return result;
		};
	const handle = {
		getState: () => state,
		subscribe: (listener: () => void) => {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
		methods: {
			enqueue: method("enqueue"),
			steer: method("steer"),
			remove: method("remove"),
			stopped: method("stopped"),
			clear: method("clear"),
			pause: method("pause"),
			resume: method("resume"),
			reorder: method("reorder"),
			beginEdit: method("beginEdit", { draft: null }),
			setEditDraft: method("setEditDraft"),
			commitEdit: method("commitEdit", true),
			cancelEdit: method("cancelEdit"),
		},
	} as unknown as Handle;
	return {
		handle,
		call,
		set(chatId: string, queue: ChatQueue) {
			state = { queues: { ...state.queues, [chatId]: queue } };
			for (const listener of listeners) listener();
		},
	};
}

function message(text: string, patch: Partial<ComposerPrompt> = {}): ComposerPrompt {
	return { text, files: [], ...patch };
}

function setup(patch: Partial<MainPromptQueueOptions> = {}, queues = fakeQueues()) {
	const onError = vi.fn();
	const queue = createMainPromptQueue({
		queue: () => queues.handle,
		chatId: () => "ses_a",
		chatWorking: () => false,
		prompt: () => ({ getAgent: () => "code" }),
		onError,
		...patch,
	});
	const send = vi.fn(
		async (_message: ComposerPrompt) => undefined as void | "returned-to-composer",
	);
	queue.setDriver({ send });
	return { queue, queues, send, onError };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

/** The ids the window queued in main, in order. */
const enqueued = (queues: ReturnType<typeof fakeQueues>) =>
	queues.call.mock.calls
		.filter(([name]) => name === "enqueue")
		.map(([, input]) => (input as { id: string }).id);

/** Holds main's answer to the next call until the returned release. */
function holdNextCall(queues: ReturnType<typeof fakeQueues>): () => void {
	let release = () => {};
	queues.call.mockImplementationOnce(
		() => new Promise<undefined>((resolve) => (release = () => resolve(undefined))),
	);
	return () => release();
}

describe("createMainPromptQueue", () => {
	it("sends straight through the thread while nothing is in the way", async () => {
		const { queue, queues, send } = setup();

		void queue.send(message("Hi"));
		await flush();

		expect(send).toHaveBeenCalledOnce();
		expect(queues.call).not.toHaveBeenCalled();
	});

	it("sends a draft's first message through the thread, which creates its chat", async () => {
		const { queue, send } = setup({ chatId: () => null, chatWorking: () => true });

		void queue.send(message("Hi"));
		await flush();

		expect(send).toHaveBeenCalledOnce();
	});

	it("queues in main while the chat works, prepared as the composer holds it", async () => {
		const { queue, queues, send } = setup({ chatWorking: () => true });

		void queue.send(message("Then add tests"));
		await flush();

		expect(send).not.toHaveBeenCalled();
		expect(queues.call).toHaveBeenCalledWith("enqueue", {
			chatId: "ses_a",
			id: expect.any(String),
			prompt: expect.objectContaining({ text: "Then add tests", agent: "code" }),
		});
	});

	it("lists a prompt the moment it is queued, under the id main gets", async () => {
		const queues = fakeQueues();
		const { queue } = setup({ chatWorking: () => true }, queues);
		const listener = vi.fn();
		queue.subscribe(listener);

		void queue.send(
			message("Read this", {
				files: [
					{ id: "a1", name: "shot.png", mime: "image/png", url: "data:image/png;base64,AA==" },
				],
			}),
		);

		// Before the prompt is prepared or main has answered.
		expect(listener).toHaveBeenCalled();
		expect(queue.listedItems()).toEqual([
			{
				id: expect.any(String),
				prompt: "Read this",
				text: "Read this",
				attachmentPreview: { name: "shot.png", src: "data:image/png;base64,AA==" },
			},
		]);

		const id = queue.listedItems()[0]!.id;
		await flush();
		expect(enqueued(queues)).toEqual([id]);
		queues.set("ses_a", { ...EMPTY, items: [{ id, prompt: "Read this", text: "Read this" }] });

		expect(queue.listedItems().map((item) => item.id)).toEqual([id]);
	});

	it("lists a prompt once when main's state lists it before main answers", async () => {
		const queues = fakeQueues();
		const { queue } = setup({ chatWorking: () => true }, queues);
		queue.subscribe(() => undefined);
		const answer = holdNextCall(queues);

		void queue.send(message("Then add tests"));
		await flush();
		const [id] = enqueued(queues);
		queues.set("ses_a", { ...EMPTY, items: [{ id: id!, prompt: "Then add tests", text: "" }] });

		expect(queue.listedItems().map((item) => item.id)).toEqual([id]);
		answer();
		await flush();
		expect(queue.listedItems().map((item) => item.id)).toEqual([id]);
	});

	it("doesn't queue a prompt deleted before main had it", async () => {
		const queues = fakeQueues();
		const { queue } = setup({ chatWorking: () => true }, queues);
		queue.subscribe(() => undefined);

		void queue.send(message("Never mind"));
		queue.remove(queue.listedItems()[0]!.id);
		await flush();

		expect(queue.listedItems()).toEqual([]);
		expect(queues.call).not.toHaveBeenCalled();
	});

	it("does what the person did to a row on its way to main once main has it", async () => {
		const queues = fakeQueues();
		const { queue } = setup({ chatWorking: () => true }, queues);
		queue.subscribe(() => undefined);
		const answer = holdNextCall(queues);
		void queue.send(message("Urgent"));
		await flush();
		const [id] = enqueued(queues);

		queue.sendNow(id!);
		expect(queue.beginEdit(id!)).toBe("Urgent");
		queue.remove(id!);
		await flush();
		expect(queues.call.mock.calls.map(([name]) => name)).toEqual(["enqueue"]);
		expect(queue.listedItems()).toEqual([]);

		answer();
		await flush();
		expect(queues.call.mock.calls).toEqual([
			["enqueue", expect.objectContaining({ id })],
			["steer", { chatId: "ses_a", id }],
			["beginEdit", { chatId: "ses_a", id }],
			["remove", { chatId: "ses_a", id }],
		]);
	});

	it("drops a prompt it listed when main couldn't queue it", async () => {
		const queues = fakeQueues();
		const { queue, onError } = setup({ chatWorking: () => true }, queues);
		queue.subscribe(() => undefined);
		queues.call.mockRejectedValueOnce(new Error("gone"));

		void queue.send(message("Then add tests"));
		expect(queue.listedItems()).toHaveLength(1);
		await flush();

		expect(onError).toHaveBeenCalledWith(new Error("gone"));
		expect(queue.listedItems()).toEqual([]);
	});

	it("queues anything sent while the thread runs", async () => {
		let running = false;
		const { queue, queues, send } = setup({ threadRunning: () => running });
		running = true;
		void queue.send(message("Later"));
		await flush();

		expect(send).not.toHaveBeenCalled();
		expect(queues.call.mock.calls.map(([name]) => name)).toEqual(["enqueue"]);
	});

	it("queues a failed direct send in main, paused, and says why", async () => {
		const { queue, queues, send, onError } = setup();
		send.mockRejectedValueOnce(new Error("offline"));

		void queue.send(message("Hi"));
		await vi.waitFor(() =>
			expect(queues.call).toHaveBeenCalledWith(
				"enqueue",
				expect.objectContaining({ failed: true }),
			),
		);
		expect(onError).toHaveBeenCalledWith(new Error("offline"));
	});

	it("leaves a send the thread returned to the composer alone", async () => {
		const { queue, queues, send } = setup();
		send.mockResolvedValueOnce("returned-to-composer");

		void queue.send(message("Hi"));
		await flush();

		expect(queues.call).not.toHaveBeenCalled();
	});

	it("says a prompt couldn't be queued without the queue", async () => {
		const { queue, onError } = setup({ queue: () => null, chatWorking: () => true });

		void queue.send(message("Hi"));
		await flush();

		expect(onError).toHaveBeenCalledWith(new Error("The prompt couldn't be queued."));
	});

	it("mirrors main's queue and forwards the composer's actions", async () => {
		const queues = fakeQueues();
		const { queue } = setup({}, queues);
		const listener = vi.fn();
		const stop = queue.subscribe(listener);
		const item = { id: "q1", prompt: "First", text: "First" };

		queues.set("ses_a", { ...EMPTY, items: [item], paused: true });

		expect(listener).toHaveBeenCalled();
		expect(queue.listedItems()).toEqual([item]);
		expect(queue.getControlsState()).toEqual({ paused: true, editingId: undefined });
		expect(queue.getSnapshot()).toBeGreaterThan(0);

		queue.sendNow("q1");
		queue.remove("q1");
		queue.stopped();
		queue.pause();
		queue.resume();
		queue.reorder(["q1"]);
		await flush();

		expect(queues.call.mock.calls.map(([name]) => name)).toEqual([
			"steer",
			"remove",
			"stopped",
			"pause",
			"resume",
			"reorder",
		]);
		stop();
	});

	it("answers edits at once from the mirrored state", async () => {
		const queues = fakeQueues({
			ses_a: { ...EMPTY, items: [{ id: "q1", prompt: "First", text: "First" }] },
		});
		const { queue } = setup({}, queues);
		queue.subscribe(() => undefined);

		expect(queue.beginEdit("missing")).toBeUndefined();
		expect(queue.beginEdit("q1")).toBe("First");
		queue.setEditDraft("Fir");
		expect(queue.getEditDraft()).toBe("Fir");
		expect(queue.commitEdit("missing", "x")).toBe(false);
		expect(queue.commitEdit("q1", "  ")).toBe(false);
		expect(queue.commitEdit("q1", "Final")).toBe(true);
		queue.cancelEdit();
		await flush();

		expect(queues.call).toHaveBeenCalledWith("beginEdit", { chatId: "ses_a", id: "q1" });
		expect(queues.call).toHaveBeenCalledWith("setEditDraft", { chatId: "ses_a", text: "Fir" });
		expect(queues.call).toHaveBeenCalledWith("commitEdit", {
			chatId: "ses_a",
			id: "q1",
			text: { text: "Final", textParts: [{ type: "text", text: "Final" }] },
		});
		expect(queues.call).toHaveBeenCalledWith("cancelEdit", { chatId: "ses_a" });
	});

	it("reopens an edit with the draft main kept", () => {
		const queues = fakeQueues({
			ses_a: {
				...EMPTY,
				items: [{ id: "q1", prompt: "First", text: "First" }],
				editing: { id: "q1", draft: "Firstly" },
			},
		});
		const { queue } = setup({}, queues);
		queue.subscribe(() => undefined);

		expect(queue.getEditDraft()).toBe("Firstly");
		expect(queue.beginEdit("q1")).toBe("Firstly");
	});

	it("does nothing for a draft without a chat", async () => {
		const { queue, queues } = setup({ chatId: () => null });

		queue.pause();
		queue.setEditDraft("x");
		await flush();

		expect(queues.call).not.toHaveBeenCalled();
		expect(queue.listedItems()).toEqual([]);
	});
});
