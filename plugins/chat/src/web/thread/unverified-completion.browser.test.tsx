import { useEffect, useState, type ComponentProps } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";

import type { PluginEntry } from "@kilo-desktop/kernel";

import {
	CHAT_TELEMETRY_EVENTS,
	chatPaneObject,
	ModelSource,
	SUBAGENT_PANE_KIND,
	subagentPaneId,
	type ModelSourceImplementation,
} from "../../contracts";
import { agentPane, chatSummary } from "../../test/chat-host";
import {
	assistantMessage,
	FakeKiloServer,
	userMessage,
	type FakeMessage,
} from "../../test/fake-kilo-server";
import { renderChat } from "../../test/render-chat";
import { isCompletionClaim, turnDidWork } from "./unverified-completion";

// Spied on, not replaced: one test counts how often a chat is scanned.
vi.mock("./unverified-completion", { spy: true });

afterEach(() => {
	vi.unstubAllGlobals();
});

const NOTE = "kilo-turn-unverified-completion";
const CLAIM = "Feature added; tests passing.";

const LOCAL = "kilo-desktop-model-server";

/**
 * A model source serving `chatOnlyModelIds` without tools. Given `loaded`, its
 * models stay unknown until that resolves.
 */
function chatOnlySource(chatOnlyModelIds: string[], loaded?: Promise<unknown>) {
	function LoadingState({ children }: ComponentProps<ModelSourceImplementation["State"]>) {
		const [pending, setPending] = useState(true);
		useEffect(() => void loaded?.then(() => setPending(false)), []);
		return pending
			? children({ status: null, modelIds: [], pending, chatOnlyModelIds: [] })
			: children({ status: null, modelIds: chatOnlyModelIds, pending, chatOnlyModelIds });
	}
	const web: PluginEntry = {
		register(sdk) {
			sdk.extensions.implement(ModelSource, "local", {
				State: loaded
					? LoadingState
					: ({ children }) =>
							children({
								status: null,
								modelIds: chatOnlyModelIds,
								pending: false,
								chatOnlyModelIds,
							}),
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

const claimEvents = (host: Awaited<ReturnType<typeof showChat>>) =>
	host.telemetry.events(CHAT_TELEMETRY_EVENTS.completionClaimed);

/** Streams `message` as a running turn, then settles it on screen. */
async function settleOnScreen(host: Awaited<ReturnType<typeof showChat>>, message: FakeMessage) {
	const { sessionID } = message.info;
	await vi.waitFor(() => expect(host.server.openStreams).toBe(1));
	host.server.emit("session.status", { sessionID, status: { type: "busy" } });
	host.server.emit("message.updated", {
		info: { ...message.info, time: { created: Date.now() }, finish: undefined },
	});
	for (const part of message.parts) host.server.emit("message.part.updated", { part });
	await expect.element(page.getByText(CLAIM).last()).toBeVisible();
	host.server.emit("message.updated", { info: message.info });
	host.server.emit("session.idle", { sessionID });
}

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
		expect(claimEvents(host)).toEqual([]);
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

	it("isn't counted as a model with tools while its source is still loading", async () => {
		const loading = new EventTarget();
		const loaded = new Promise((resolve) => loading.addEventListener("done", resolve));
		const host = await showChat(
			[userMessage("ses_a", "msg_1", "Add the feature")],
			[chatOnlySource(["qwen"], loaded)],
		);
		await settleOnScreen(
			host,
			fromChatOnlyModel(
				assistantMessage("ses_a", "msg_2", "msg_1", [
					completedTool("read", { filePath: "/projects/app/a.ts" }),
					reply(CLAIM),
				]),
			),
		);
		// The work folds only once the turn has settled.
		await expect.element(page.getByTestId("kilo-turn-work-toggle")).toBeVisible();

		loading.dispatchEvent(new Event("done"));

		await expect.element(page.getByTestId(NOTE)).toBeVisible();
		await vi.waitFor(() => expect(shownEvents(host)).toHaveLength(1));
		expect(claimEvents(host)).toEqual([]);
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
		// Loaded from history, so it isn't counted either.
		expect(claimEvents(host)).toEqual([]);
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

	it.each([
		{ turn: "did no work", tools: [], didWork: false },
		{
			turn: "had its only command blocked",
			tools: [
				{
					...completedTool("bash", { command: "echo hello > kilo.txt" }),
					state: {
						status: "error",
						input: { command: "echo hello > kilo.txt" },
						error:
							"The user has specified a rule which prevents you from using this specific tool call.",
						time: { start: 1, end: 2 },
					},
				},
			],
			didWork: false,
		},
		{
			turn: "edited a file",
			tools: [completedTool("write", { filePath: "/projects/app/a.ts", content: "x" })],
			didWork: true,
		},
	])("reports a claim once, without a note, when the turn $turn", async ({ tools, didWork }) => {
		const host = await showChat([userMessage("ses_a", "msg_1", "Add the feature")]);

		await settleOnScreen(
			host,
			assistantMessage("ses_a", "msg_2", "msg_1", [...tools, reply(CLAIM)]),
		);

		await vi.waitFor(() =>
			expect(claimEvents(host)).toEqual([
				{ agent: "code", localModel: false, didWork, earlierWork: false },
			]),
		);
		host.rerender();
		await expect.element(page.getByText(CLAIM)).toBeVisible();
		expect(claimEvents(host)).toHaveLength(1);
		expect(shownEvents(host)).toEqual([]);
		await expect.element(page.getByTestId(NOTE)).not.toBeInTheDocument();
	});

	it("reports that an earlier turn did work, as when it is asked what it changed", async () => {
		const host = await showChat([
			userMessage("ses_a", "msg_1", "Add the feature"),
			assistantMessage("ses_a", "msg_2", "msg_1", [
				completedTool("write", { filePath: "/projects/app/a.ts", content: "x" }),
				reply("The feature is in a.ts."),
			]),
			userMessage("ses_a", "msg_3", "What did you change?"),
		]);

		await settleOnScreen(host, assistantMessage("ses_a", "msg_4", "msg_3", [reply(CLAIM)]));

		await vi.waitFor(() =>
			expect(claimEvents(host)).toEqual([
				{ agent: "code", localModel: false, didWork: false, earlierWork: true },
			]),
		);
	});

	it("reports a claim by a local model whose coding tools are on as local", async () => {
		const host = await showChat(
			[userMessage("ses_a", "msg_1", "Add the feature")],
			[chatOnlySource([])],
		);

		await settleOnScreen(
			host,
			fromChatOnlyModel(assistantMessage("ses_a", "msg_2", "msg_1", [reply(CLAIM)])),
		);

		await vi.waitFor(() =>
			expect(claimEvents(host)).toEqual([
				{ agent: "code", localModel: true, didWork: false, earlierWork: false },
			]),
		);
	});

	it("doesn't check a settled claim again while a later turn streams", async () => {
		const host = await showChat([
			userMessage("ses_a", "msg_01", "Hello"),
			assistantMessage("ses_a", "msg_02", "msg_01", [reply("Hi there.")]),
			userMessage("ses_a", "msg_1", "Add the feature"),
		]);
		await settleOnScreen(host, assistantMessage("ses_a", "msg_2", "msg_1", [reply(CLAIM)]));
		await vi.waitFor(() => expect(claimEvents(host)).toHaveLength(1));

		const next = userMessage("ses_a", "msg_3", "Now explain it");
		const answer = assistantMessage("ses_a", "msg_4", "msg_3", [reply("Word 0")]);
		host.server.emit("session.status", { sessionID: "ses_a", status: { type: "busy" } });
		host.server.emit("message.updated", { info: next.info });
		host.server.emit("message.part.updated", { part: next.parts[0] });
		host.server.emit("message.updated", {
			info: { ...answer.info, time: { created: Date.now() }, finish: undefined },
		});
		host.server.emit("message.part.updated", { part: answer.parts[0] });
		await expect.element(page.getByText("Word 0")).toBeVisible();
		vi.mocked(turnDidWork).mockClear();
		vi.mocked(isCompletionClaim).mockClear();

		for (let word = 1; word <= 5; word++) {
			const text = `Word ${String(word)}`;
			host.server.emit("message.part.updated", { part: { ...answer.parts[0], text } });
			await expect.element(page.getByText(text)).toBeVisible();
		}

		expect(turnDidWork).not.toHaveBeenCalled();
		expect(isCompletionClaim).not.toHaveBeenCalled();
	});

	it("isn't counted in a subagent's pane, which can't tell chat-only models apart", async () => {
		const server = new FakeKiloServer();
		const delegation = {
			...completedTool("task", { description: "Audit login", subagent_type: "explore" }),
			state: {
				status: "running",
				input: { description: "Audit login", subagent_type: "explore" },
				metadata: { sessionId: "ses_c1" },
				time: { start: 1 },
			},
		};
		server.addChat({
			id: "ses_a",
			directory: "/projects/app",
			title: "Chat",
			messages: [
				userMessage("ses_a", "msg_1", "Audit it"),
				assistantMessage("ses_a", "msg_2", "msg_1", [delegation]),
			],
		});
		server.addChat({
			id: "ses_c1",
			directory: "/projects/app",
			title: "Audit login",
			messages: [userMessage("ses_c1", "msg_c1", "Look into it")],
		});
		const host = await renderChat({
			server,
			pane: agentPane({ object: chatPaneObject("ses_a") }),
			otherPanes: [
				{
					id: subagentPaneId("ses_c1"),
					kind: SUBAGENT_PANE_KIND,
					title: "Audit login",
					object: chatPaneObject("ses_c1"),
					metadata: { chatId: "ses_a" },
					ordinal: 1,
				},
			],
			chats: [chatSummary("ses_a")],
			plugins: CHAT_ONLY,
		});
		const pane = page.getByTestId("kilo-subagent-pane");
		await expect.element(pane.getByText("Look into it")).toBeVisible();

		await settleOnScreen(
			host,
			fromChatOnlyModel(
				assistantMessage("ses_c1", "msg_c2", "msg_c1", [
					completedTool("read", { filePath: "/projects/app/a.ts" }),
					reply(CLAIM),
				]),
			),
		);

		// The work folds only once the turn has settled.
		await expect.element(pane.getByTestId("kilo-turn-work-toggle")).toBeVisible();
		expect(claimEvents(host)).toEqual([]);
	});
});
