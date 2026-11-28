import { afterEach, describe, expect, it, vi } from "vitest";

import type { DomainObjectHandle } from "@kilo-desktop/kernel";
import type { KiloServer } from "@kilo-desktop/plugin-core/contracts";

import { FakeKilo2Server } from "../../test/kilo2/fake-kilo2-server";
import { session } from "../../test/kilo2/fixtures";
import { ChatServices } from "./chat-services";
import { ChatThreadController, type ChatThreadOptions } from "./chat-thread";

afterEach(() => vi.unstubAllGlobals());

function servicesFor(server: FakeKilo2Server): ChatServices {
	const handle = {
		getState: () => ({ status: "ready" }),
		subscribe: () => () => {},
		methods: { connect: async () => server.connection },
	} as unknown as DomainObjectHandle<typeof KiloServer>;
	return new ChatServices(() => handle);
}

function threadOn(
	server: FakeKilo2Server,
	chatId: string | null,
	patch: Partial<ChatThreadOptions> = {},
) {
	server.install();
	const options: ChatThreadOptions = {
		getSystem: async () => "Workspace context",
		createChat: async () => ({ id: "ses_new", directory: "/repo" }),
		promptQueues: null,
		chatWorking: () => false,
		...patch,
	};
	return new ChatThreadController(servicesFor(server), chatId, () => options);
}

describe("ChatThreadController", () => {
	it("sends what the composer holds to its chat, with the chat's system prompt, emptying it", async () => {
		const server = new FakeKilo2Server();
		server.addChat(session("ses_1", { directory: "/repo" }));
		const thread = threadOn(server, "ses_1");
		thread.composer.setText("hi");

		expect(thread.sendComposer()).toBe(true);

		expect(thread.composer.getSnapshot()).toEqual({ text: "", attachments: [] });
		await vi.waitFor(() =>
			expect(server.requestsTo("POST", "/api/session/ses_1/prompt").map((r) => r.body)).toEqual([
				{
					id: expect.stringMatching(/^msg_/),
					text: "hi",
					metadata: { "kilo-desktop": { system: "Workspace context" } },
				},
			]),
		);
	});

	it("sends nothing from an empty composer", () => {
		const thread = threadOn(new FakeKilo2Server(), "ses_1");
		thread.composer.setText("   ");

		expect(thread.sendComposer()).toBe(false);
	});

	it("creates a draft's chat on its first send, once for sends made meanwhile", async () => {
		const server = new FakeKilo2Server();
		server.addChat(session("ses_new", { directory: "/repo" }));
		const createChat = vi.fn(async () => ({ id: "ses_new", directory: "/repo" }));
		const onChatId = vi.fn();
		const thread = threadOn(server, null, { createChat, onChatId });
		const shown = vi.fn();
		thread.subscribe(shown);

		await Promise.all([
			thread.send({ text: "first", files: [] }),
			thread.send({ text: "second", files: [] }),
		]);

		expect(createChat).toHaveBeenCalledOnce();
		expect(thread.getSessionId()).toBe("ses_new");
		expect(shown).toHaveBeenCalled();
		expect(onChatId).toHaveBeenCalledWith("ses_new");
		expect(server.promptsTo("ses_new").map((prompt) => prompt.text)).toEqual(["first", "second"]);
	});

	it("returns the message to the composer when the draft's chat can't be created", async () => {
		const onCreateFailed = vi.fn();
		const thread = threadOn(new FakeKilo2Server(), null, {
			createChat: async () => {
				throw new Error("No workspace");
			},
			onCreateFailed,
		});
		thread.composer.setText("Try this");
		thread.sendComposer();
		thread.composer.setText("more");

		await vi.waitFor(() => expect(onCreateFailed).toHaveBeenCalledWith(new Error("No workspace")));
		expect(thread.composer.getSnapshot().text).toBe("Try this\nmore");
		expect(thread.getSessionId()).toBeNull();
	});

	it("still sends a draft's first message after its pane is gone, telling no one", async () => {
		const server = new FakeKilo2Server();
		server.addChat(session("ses_new", { directory: "/repo" }));
		const onPrompted = vi.fn();
		const thread = threadOn(server, null, {
			onPrompted,
			createChat: async () => {
				// The New Session page closed while the work session started.
				thread.detach();
				return { id: "ses_new", directory: "/repo" };
			},
		});

		await thread.send({ text: "Fix the login form", files: [] });

		expect(server.promptsTo("ses_new").map((prompt) => prompt.text)).toEqual([
			"Fix the login form",
		]);
		expect(onPrompted).not.toHaveBeenCalled();
	});

	it("sends a prompt's files as v2 file inputs", async () => {
		const server = new FakeKilo2Server();
		server.addChat(session("ses_1", { directory: "/repo" }));
		const thread = threadOn(server, "ses_1");

		await thread.send({
			text: "Read this",
			files: [{ id: "f1", name: "a.txt", mime: "text/plain", url: "data:text/plain;base64,QQ==" }],
		});

		expect(server.promptsTo("ses_1")[0]?.files).toEqual([
			{ uri: "data:text/plain;base64,QQ==", name: "a.txt" },
		]);
	});
});
