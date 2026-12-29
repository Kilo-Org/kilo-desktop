import { describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";

import type { PluginEntry } from "@kilo-desktop/kernel";

import { chatPaneObject, ModelSource } from "../../contracts";
import { agentPane, chatSummary } from "../../test/chat-host";
import {
	assistantMessage,
	FakeKiloServer,
	userMessage,
	type FakeMessage,
} from "../../test/fake-kilo-server";
import { renderChat } from "../../test/render-chat";

const NOTE = "kilo-ask-mode-note";
const SWITCH = "kilo-ask-mode-switch-to-code";
const LOCAL = "kilo-desktop-model-server";
const REFUSAL = "I can't create files in Ask mode.";
const CLAIM = "File kilo.txt created successfully.";

const reply = (text: string) => ({ type: "text", text, time: { start: 1, end: 2 } });

const tool = (name: string, state: Record<string, unknown>) => ({
	type: "tool",
	tool: name,
	callID: `call_${name}`,
	state: { input: { command: "echo hello > kilo.txt" }, time: { start: 1, end: 2 }, ...state },
});

const blockedCommand = tool("bash", {
	status: "error",
	error: "The user has specified a rule which prevents you from using this specific tool call.",
});

const blockedLookup = {
	...blockedCommand,
	state: { ...blockedCommand.state, input: { command: "mise ls python 2>/dev/null" } },
};

const by = (agent: string, message: FakeMessage): FakeMessage => ({
	...message,
	info: { ...message.info, agent, mode: agent },
});

const request = by("ask", userMessage("ses_a", "msg_1", "Create kilo.txt"));
const answer = (...parts: Record<string, unknown>[]) =>
	by("ask", assistantMessage("ses_a", "msg_2", "msg_1", parts));

/** The Local Model Server, whose `qwen` has its coding tools off. */
const chatOnlySource = {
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
	web: {
		register(sdk) {
			sdk.extensions.implement(ModelSource, "local", {
				State: ({ children }) =>
					children({
						status: null,
						modelIds: ["qwen"],
						pending: false,
						chatOnlyModelIds: ["qwen"],
					}),
			});
		},
	} satisfies PluginEntry,
};

async function showChat(
	messages: FakeMessage[],
	{
		agents,
		plugins = [],
	}: { agents?: Record<string, unknown>[]; plugins?: (typeof chatOnlySource)[] } = {},
) {
	const server = new FakeKiloServer();
	if (agents) server.agents = agents;
	server.addChat({
		id: "ses_a",
		directory: "/projects/app",
		title: "Chat",
		agent: "ask",
		messages,
	});
	await renderChat({
		server,
		pane: agentPane({ object: chatPaneObject("ses_a") }),
		chats: [chatSummary("ses_a")],
		plugins,
	});
	return server;
}

describe("an Ask reply to a request that needs changes", () => {
	it.each([
		{ says: "it can't", parts: [reply(REFUSAL)] },
		{
			says: "neither, after its command was blocked",
			parts: [blockedCommand, reply('File kilo.txt content is "hello".')],
		},
		{
			says: "the file could not be created",
			parts: [blockedCommand, reply("The file `kilo.txt` could not be created.")],
		},
		{ says: "it did, though its command was blocked", parts: [blockedCommand, reply(CLAIM)] },
	])("says Ask can't change files when the agent says $says", async ({ parts }) => {
		await showChat([request, answer(...parts)]);

		await expect
			.element(page.getByTestId(NOTE).getByText("Ask mode can’t change files."))
			.toBeVisible();
	});

	it("switches the chat to Code and asks for the changes in one click", async () => {
		const server = await showChat([request, answer(reply(REFUSAL))]);
		const agent = page.getByTestId("kilo-agent-selector-trigger");
		await expect.element(agent).toHaveTextContent("Ask");

		await page.getByTestId(SWITCH).click();

		await vi.waitFor(() =>
			expect(server.requestsTo("POST", "/session/ses_a/prompt_async")).toHaveLength(1),
		);
		expect(server.requestsTo("POST", "/session/ses_a/prompt_async")[0]!.body).toMatchObject({
			agent: "code",
			parts: [{ type: "text", text: expect.stringContaining("hasn't been done yet") }],
		});
		await expect.element(agent).toHaveTextContent("Code");
		await expect.element(page.getByTestId(NOTE)).not.toBeInTheDocument();
	});

	it("offers no switch when the workspace has no Code agent", async () => {
		await showChat([request, answer(reply(REFUSAL))], {
			agents: [{ name: "ask", mode: "primary" }],
		});

		await expect.element(page.getByTestId(NOTE)).toBeVisible();
		await expect.element(page.getByTestId(SWITCH)).not.toBeInTheDocument();
	});
});

describe("no Ask note", () => {
	const earlierEdit = [
		by("code", userMessage("ses_a", "msg_01", "Create kilo.txt")),
		by(
			"code",
			assistantMessage("ses_a", "msg_02", "msg_01", [
				tool("write", { status: "completed", output: "ok", title: "", metadata: {} }),
				reply("It's there."),
			]),
		),
	];

	it.each([
		{
			when: "it answers a question, even after a blocked lookup",
			messages: [request, answer(blockedLookup, reply("The project uses Python 3.12."))],
			shown: "The project uses Python 3.12.",
		},
		{
			when: "it describes changes an earlier turn made",
			messages: [...earlierEdit, request, answer(reply(CLAIM))],
			shown: CLAIM,
		},
		{
			when: "another agent says it can't",
			messages: [request, by("code", answer(reply(REFUSAL)))],
			shown: REFUSAL,
		},
		{
			when: "the chat has moved on",
			messages: [
				request,
				answer(reply(REFUSAL)),
				by("ask", userMessage("ses_a", "msg_3", "Never mind")),
				by("ask", assistantMessage("ses_a", "msg_4", "msg_3", [reply("No problem.")])),
			],
			shown: "No problem.",
		},
	])("when $when", async ({ messages, shown }) => {
		await showChat(messages);

		await expect.element(page.getByText(shown)).toBeVisible();
		await expect.element(page.getByTestId("kilo-agent-selector-trigger")).toHaveTextContent("Ask");
		await expect.element(page.getByTestId(NOTE)).not.toBeInTheDocument();
	});

	it("when the model is chat-only, since Code couldn't change files either", async () => {
		const message = answer(reply(REFUSAL));
		await showChat(
			[request, { ...message, info: { ...message.info, providerID: LOCAL, modelID: "qwen" } }],
			{ plugins: [chatOnlySource] },
		);

		await expect.element(page.getByTestId("kilo-turn-unverified-completion")).toBeVisible();
		await expect.element(page.getByTestId(NOTE)).not.toBeInTheDocument();
	});
});
