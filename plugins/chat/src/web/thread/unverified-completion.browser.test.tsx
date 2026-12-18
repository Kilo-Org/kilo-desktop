import { afterEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";

import type { PluginEntry } from "@kilo-desktop/kernel";

import { CHAT_TELEMETRY_EVENTS, chatPaneObject, ModelSource } from "../../contracts";
import { agentPane, chatSummary } from "../../test/chat-host";
import {
	assistantMessage,
	FakeKiloServer,
	userMessage,
	type FakeMessage,
} from "../../test/fake-kilo-server";
import { renderChat } from "../../test/render-chat";

afterEach(() => {
	vi.unstubAllGlobals();
});

const NOTE = "kilo-turn-unverified-completion";
const CLAIM = "Feature added; tests passing.";

const LOCAL = "kilo-desktop-model-server";

/** A model source serving `chatOnlyModelIds` without tools. */
function chatOnlySource(chatOnlyModelIds: string[]) {
	const web: PluginEntry = {
		register(sdk) {
			sdk.extensions.implement(ModelSource, "local", {
				State: ({ children }) =>
					children({ status: null, modelIds: chatOnlyModelIds, pending: false, chatOnlyModelIds }),
			});
		},
	};
	return {
		manifest: {
			manifestVersion: 1 as const,
			id: "acme.local",
			displayName: "Acme local",
			version: "1.0.0",
			requires: { "kilo.chat/model-source": "optional" as const },
			contributes: {
				extensions: {
					"kilo.chat/model-source": [{ id: "local", aiProviderId: LOCAL, title: "Local" }],
				},
			},
		},
		web,
	};
}

async function showChat(
	messages: FakeMessage[],
	plugins: ReturnType<typeof chatOnlySource>[] = [],
) {
	const server = new FakeKiloServer();
	server.addChat({ id: "ses_a", directory: "/projects/app", title: "Chat", messages });
	return renderChat({
		server,
		pane: agentPane({ object: chatPaneObject("ses_a") }),
		chats: [chatSummary("ses_a")],
		plugins,
	});
}

const reply = (text: string) => ({ type: "text", text, time: { start: 1, end: 2 } });

const completedTool = (tool: string, input: Record<string, unknown>, output = "ok") => ({
	type: "tool",
	tool,
	callID: `call_${tool}`,
	state: {
		status: "completed",
		input,
		output,
		title: "",
		metadata: {},
		time: { start: 1, end: 2 },
	},
});

const shownEvents = (host: Awaited<ReturnType<typeof showChat>>) =>
	host.telemetry.events(CHAT_TELEMETRY_EVENTS.unverifiedCompletionShown);

/** Kilo recorded the local chat-only model for this reply. */
const fromChatOnlyModel = (message: FakeMessage): FakeMessage => ({
	...message,
	info: { ...message.info, providerID: LOCAL, modelID: "qwen" },
});

const CHAT_ONLY = [chatOnlySource(["qwen"])];

describe("a chat-only model's reply that claims work the turn didn't do", () => {
	it("notes it when the turn settles, and reports it once", async () => {
		const host = await showChat([userMessage("ses_a", "msg_1", "Add the feature")], CHAT_ONLY);
		await expect.element(page.getByText("Add the feature")).toBeVisible();
		await vi.waitFor(() => expect(host.server.openStreams).toBe(1));
		const done = fromChatOnlyModel(assistantMessage("ses_a", "msg_2", "msg_1", [reply(CLAIM)]));
		const running = { ...done.info, time: { created: Date.now() }, finish: undefined };

		host.server.emit("session.status", { sessionID: "ses_a", status: { type: "busy" } });
		host.server.emit("message.updated", { info: running });
		host.server.emit("message.part.updated", { part: done.parts[0] });
		await expect.element(page.getByText(CLAIM)).toBeVisible();
		await expect.element(page.getByTestId(NOTE)).not.toBeInTheDocument();

		host.server.emit("message.updated", { info: done.info });
		host.server.emit("session.idle", { sessionID: "ses_a" });

		await expect
			.element(page.getByTestId(NOTE))
			.toHaveTextContent("No files were changed or commands run in this turn.");
		await expect.element(page.getByTestId(NOTE)).not.toHaveTextContent("coding tools");
		await vi.waitFor(() =>
			expect(shownEvents(host)).toEqual([{ agent: "code", chatOnlyModel: true, reason: "claim" }]),
		);
		// The same turn runs again and settles again: the note remounts.
		host.server.emit("session.status", { sessionID: "ses_a", status: { type: "busy" } });
		host.server.emit("message.updated", { info: running });
		await expect.element(page.getByTestId(NOTE)).not.toBeInTheDocument();
		host.server.emit("message.updated", { info: done.info });
		host.server.emit("session.idle", { sessionID: "ses_a" });
		await expect.element(page.getByTestId(NOTE)).toBeVisible();
		host.rerender();
		await expect.element(page.getByTestId(NOTE)).toBeVisible();
		expect(shownEvents(host)).toHaveLength(1);
	});

	it("notes a claim loaded from history without reporting it", async () => {
		const host = await showChat(
			[
				userMessage("ses_a", "msg_1", "Add the feature"),
				fromChatOnlyModel(
					assistantMessage("ses_a", "msg_2", "msg_1", [
						completedTool("read", { filePath: "/projects/app/a.ts" }),
						reply(CLAIM),
					]),
				),
			],
			CHAT_ONLY,
		);

		await expect.element(page.getByTestId(NOTE)).toBeVisible();
		expect(shownEvents(host)).toEqual([]);
	});

	it.each([
		"I can't create the README.md file.",
		// The refusal wins over the claim in the help that follows it.
		"I can't create the README.md file. I've written the contents below.",
	])("notes its refusal to change files, and reports it as a refusal: %j", async (refusal) => {
		const host = await showChat(
			[userMessage("ses_a", "msg_1", "Create a README.md file")],
			CHAT_ONLY,
		);
		await expect.element(page.getByText("Create a README.md file")).toBeVisible();
		await vi.waitFor(() => expect(host.server.openStreams).toBe(1));
		const done = fromChatOnlyModel(assistantMessage("ses_a", "msg_2", "msg_1", [reply(refusal)]));

		host.server.emit("session.status", { sessionID: "ses_a", status: { type: "busy" } });
		host.server.emit("message.updated", {
			info: { ...done.info, time: { created: Date.now() }, finish: undefined },
		});
		host.server.emit("message.part.updated", { part: done.parts[0] });
		await expect.element(page.getByText(refusal)).toBeVisible();
		host.server.emit("message.updated", { info: done.info });
		host.server.emit("session.idle", { sessionID: "ses_a" });

		await expect
			.element(page.getByTestId(NOTE))
			.toHaveTextContent("No files were changed or commands run in this turn.");
		await vi.waitFor(() =>
			expect(shownEvents(host)).toEqual([
				{ agent: "code", chatOnlyModel: true, reason: "refusal" },
			]),
		);
	});

	it("says nothing for a plain answer", async () => {
		await showChat(
			[
				userMessage("ses_a", "msg_1", "Which Python?"),
				fromChatOnlyModel(
					assistantMessage("ses_a", "msg_2", "msg_1", [reply("The project uses Python 3.12.")]),
				),
			],
			CHAT_ONLY,
		);

		await expect.element(page.getByText("The project uses Python 3.12.")).toBeVisible();
		await expect.element(page.getByTestId(NOTE)).not.toBeInTheDocument();
	});
});

describe("a model with coding tools", () => {
	it("gets no note when it claims work the turn didn't do", async () => {
		const host = await showChat([
			userMessage("ses_a", "msg_1", "Add the feature"),
			assistantMessage("ses_a", "msg_2", "msg_1", [reply(CLAIM)]),
		]);

		await expect.element(page.getByText(CLAIM)).toBeVisible();
		await expect.element(page.getByTestId(NOTE)).not.toBeInTheDocument();
		expect(shownEvents(host)).toEqual([]);
	});

	it("gets no note when a local model has its coding tools on", async () => {
		await showChat(
			[
				userMessage("ses_a", "msg_1", "Create test.py"),
				fromChatOnlyModel(
					assistantMessage("ses_a", "msg_2", "msg_1", [reply("I have created the test.py file.")]),
				),
			],
			[chatOnlySource([])],
		);

		await expect.element(page.getByText("I have created the test.py file.")).toBeVisible();
		await expect.element(page.getByTestId(NOTE)).not.toBeInTheDocument();
	});

	it("gets no note when it refuses", async () => {
		await showChat([
			userMessage("ses_a", "msg_1", "Delete the repo"),
			assistantMessage("ses_a", "msg_2", "msg_1", [reply("I can't delete the repository.")]),
		]);

		await expect.element(page.getByText("I can't delete the repository.")).toBeVisible();
		await expect.element(page.getByTestId(NOTE)).not.toBeInTheDocument();
	});
});
