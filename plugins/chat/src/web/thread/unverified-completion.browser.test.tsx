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

describe("a reply that claims work the turn didn't do", () => {
	it("notes it when the turn settles, and reports it once", async () => {
		const host = await showChat([userMessage("ses_a", "msg_1", "Add the feature")]);
		await expect.element(page.getByText("Add the feature")).toBeVisible();
		await vi.waitFor(() => expect(host.server.openStreams).toBe(1));
		const done = assistantMessage("ses_a", "msg_2", "msg_1", [reply(CLAIM)]);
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
			.toHaveTextContent("No files were changed and no commands were run in this turn.");
		await vi.waitFor(() =>
			expect(shownEvents(host)).toEqual([{ agent: "code", chatOnlyModel: false }]),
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
		const host = await showChat([
			userMessage("ses_a", "msg_1", "Add the feature"),
			assistantMessage("ses_a", "msg_2", "msg_1", [
				completedTool("read", { filePath: "/projects/app/a.ts" }),
				reply(CLAIM),
			]),
		]);

		await expect.element(page.getByTestId(NOTE)).toBeVisible();
		expect(shownEvents(host)).toEqual([]);
	});

	it("adds that a chat-only model has no coding tools", async () => {
		const answered = assistantMessage("ses_a", "msg_2", "msg_1", [reply(CLAIM)]);
		await showChat(
			[
				userMessage("ses_a", "msg_1", "Add the feature"),
				{ ...answered, info: { ...answered.info, providerID: LOCAL, modelID: "qwen" } },
			],
			[chatOnlySource(["qwen"])],
		);

		await expect
			.element(page.getByTestId(NOTE))
			.toHaveTextContent(
				"No files were changed and no commands were run in this turn. This model has no coding tools.",
			);
	});

	it("says nothing when the turn edited a file", async () => {
		await showChat([
			userMessage("ses_a", "msg_1", "Add the feature"),
			assistantMessage("ses_a", "msg_2", "msg_1", [
				completedTool("edit", {
					filePath: "/projects/app/a.ts",
					oldString: "a",
					newString: "b",
				}),
				reply(CLAIM),
			]),
		]);

		await expect.element(page.getByText(CLAIM)).toBeVisible();
		await expect.element(page.getByTestId(NOTE)).not.toBeInTheDocument();
	});

	it("says nothing when the turn delegated to a subagent", async () => {
		await showChat([
			userMessage("ses_a", "msg_1", "Add the feature"),
			assistantMessage("ses_a", "msg_2", "msg_1", [
				completedTool(
					"task",
					{ description: "Add it", subagent_type: "general" },
					"<task_result>ok</task_result>",
				),
				reply(CLAIM),
			]),
		]);

		await expect.element(page.getByText(CLAIM)).toBeVisible();
		await expect.element(page.getByTestId(NOTE)).not.toBeInTheDocument();
	});

	it("says nothing for a plain answer", async () => {
		await showChat([
			userMessage("ses_a", "msg_1", "Which Python?"),
			assistantMessage("ses_a", "msg_2", "msg_1", [reply("The project uses Python 3.12.")]),
		]);

		await expect.element(page.getByText("The project uses Python 3.12.")).toBeVisible();
		await expect.element(page.getByTestId(NOTE)).not.toBeInTheDocument();
	});
});
