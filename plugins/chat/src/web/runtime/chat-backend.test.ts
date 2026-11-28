import { MessageNotSentError } from "@assistant-ui/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { DomainObjectHandle } from "@kilo-desktop/kernel";
import type { KiloServer } from "@kilo-desktop/plugin-core/contracts";

import { FakeKilo2Server } from "../../test/kilo2/fake-kilo2-server";
import { session } from "../../test/kilo2/fixtures";
import { createChatBackend, draftText } from "./chat-backend";
import { ChatServices } from "./chat-services";

afterEach(() => vi.unstubAllGlobals());

function servicesFor(server: FakeKilo2Server): ChatServices {
	const handle = {
		getState: () => ({ status: "ready" }),
		subscribe: () => () => {},
		methods: { connect: async () => server.connection },
	} as unknown as DomainObjectHandle<typeof KiloServer>;
	return new ChatServices(() => handle);
}

const firstMessage = (text: string) => ({
	role: "user",
	content: [{ type: "text", text }],
	attachments: [],
});

describe("draftText", () => {
	it("names the files a draft can no longer carry", () => {
		expect(
			draftText([
				{ type: "text", text: "Look" },
				{ type: "file", data: "data:,x", mimeType: "text/plain", filename: "notes.txt" },
			]),
		).toBe("Look\n\n(Re-attach these files: notes.txt)");
	});
});

describe("createChatBackend", () => {
	it("reads and prompts every chat through the window's one client", async () => {
		const server = new FakeKilo2Server();
		server.addChat(session("ses_1", { directory: "/repo" }));
		server.install();
		const backend = createChatBackend({
			services: servicesFor(server),
			createChat: async () => ({ id: "ses_1", directory: "/repo" }),
			getSystem: () => "Workspace context",
		});

		await expect(backend.client.session.get({ sessionID: "ses_1" })).resolves.toMatchObject({
			id: "ses_1",
		});
		await backend.threads.controllerFor("ses_1").sendMessage({
			role: "user",
			content: [{ type: "text", text: "hi" }],
			parentId: null,
			sourceId: null,
			runConfig: undefined,
			attachments: [],
			metadata: { custom: {} },
		} as never);

		expect(server.requestsTo("POST", "/api/session/ses_1/prompt").map((r) => r.body)).toEqual([
			{
				id: expect.stringMatching(/^msg_/),
				text: "hi",
				metadata: { "kilo-desktop": { system: "Workspace context" } },
			},
		]);
		await expect(backend.listSessionPage!({})).resolves.toEqual({ sessions: [] });
	});

	it("sends the message a draft's thread takes once its chat exists", async () => {
		const server = new FakeKilo2Server();
		server.addChat(session("ses_new", { directory: "/repo" }));
		server.install();
		const backend = createChatBackend({
			services: servicesFor(server),
			createChat: async () => ({ id: "ses_new", directory: "/repo" }),
		});

		const sent = backend.threads.holdFirstMessage(firstMessage("first") as never, {});
		await backend.initializeSession();
		await sent;

		expect(server.promptsTo("ses_new").map((prompt) => prompt.text)).toEqual(["first"]);
	});

	it("sends a draft's first message when its thread is gone before taking it", async () => {
		const server = new FakeKilo2Server();
		server.addChat(session("ses_new", { directory: "/repo" }));
		server.install();
		const backend = createChatBackend({
			services: servicesFor(server),
			createChat: async () => {
				// The New Session page closed while the work session started.
				backend.threads.draft.detach();
				return { id: "ses_new", directory: "/repo" };
			},
		});
		backend.threads.noteDraft(firstMessage("Fix the login form") as never);

		await backend.initializeSession();

		await vi.waitFor(() =>
			expect(server.promptsTo("ses_new").map((prompt) => prompt.text)).toEqual([
				"Fix the login form",
			]),
		);
	});

	it("sends a draft's first message once, when the thread took it", async () => {
		const server = new FakeKilo2Server();
		server.addChat(session("ses_new", { directory: "/repo" }));
		server.install();
		const backend = createChatBackend({
			services: servicesFor(server),
			createChat: async () => ({ id: "ses_new", directory: "/repo" }),
		});
		backend.threads.noteDraft(firstMessage("once") as never);

		await backend.initializeSession();
		await backend.threads.holdFirstMessage(firstMessage("once") as never, {});
		backend.threads.draft.detach();

		expect(server.promptsTo("ses_new")).toHaveLength(1);
	});

	it("keeps a draft's first message as the work session's draft when it fails unseen", async () => {
		const server = new FakeKilo2Server();
		server.install();
		const onOrphanedFirstMessage = vi.fn();
		const backend = createChatBackend({
			services: servicesFor(server),
			createChat: async () => {
				backend.threads.draft.detach();
				return { id: "ses_gone", directory: "/repo", workSessionId: "ws_1" };
			},
			onOrphanedFirstMessage,
		});
		backend.threads.noteDraft(firstMessage("lost") as never);

		await backend.initializeSession();

		await vi.waitFor(() =>
			expect(onOrphanedFirstMessage).toHaveBeenCalledWith(
				expect.objectContaining({ id: "ses_gone", workSessionId: "ws_1" }),
				[{ type: "text", text: "lost" }],
			),
		);
	});

	it("creates a draft's chat, handing the draft back to the composer when that fails", async () => {
		const server = new FakeKilo2Server();
		const onCreateFailed = vi.fn();
		const created = createChatBackend({
			services: servicesFor(server),
			createChat: async () => ({ id: "ses_new", directory: "/repo" }),
		});
		const failing = createChatBackend({
			services: servicesFor(server),
			createChat: async () => {
				throw new Error("No workspace");
			},
			onCreateFailed,
		});

		await expect(created.initializeSession()).resolves.toEqual({
			id: "ses_new",
			directory: "/repo",
		});
		await expect(failing.initializeSession()).rejects.toBeInstanceOf(MessageNotSentError);
		expect(onCreateFailed).toHaveBeenCalledWith(new Error("No workspace"));
	});
});
