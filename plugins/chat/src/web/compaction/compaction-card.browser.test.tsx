import { describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";

import type { ChatSummary } from "@kilo-desktop/plugin-core/contracts";

import { chatPaneObject } from "../../contracts";
import { agentPane, chatSummary } from "../../test/chat-host";
import {
	assistantMessage,
	FakeKiloServer,
	userMessage,
	type FakeMessage,
} from "../../test/fake-kilo-server";
import { renderChat } from "../../test/render-chat";

const QUESTION = "Refactor the login flow";
const SUMMARY = "Summary body: the login flow moved to auth.ts";
const REPLY = "Here is the rest of the refactor.";
const OVERFLOW_MESSAGE = "request (40960 tokens) exceeds the available context size (32768 tokens)";
const T = 1_800_000_000_000;

interface CompactionRequest {
	readonly auto: boolean;
	readonly overflow?: boolean;
	readonly tail_start_id?: string;
}

/** A turn Kilo compacted: the prompt, a reply, the hidden request, the summary, and what followed. */
function compactedChat(request: CompactionRequest, options: { continued?: boolean } = {}) {
	const user = userMessage("ses_a", "msg_1", QUESTION, T);
	const before = assistantMessage(
		"ses_a",
		"msg_2",
		"msg_1",
		[{ type: "text", text: "Partial" }],
		T + 1,
	);
	const compaction: FakeMessage = {
		info: {
			id: "msg_3",
			sessionID: "ses_a",
			role: "user",
			time: { created: T + 2 },
			agent: "code",
		},
		parts: [
			{ id: "msg_3_p", sessionID: "ses_a", messageID: "msg_3", type: "compaction", ...request },
		],
	};
	const summary = assistantMessage(
		"ses_a",
		"msg_4",
		"msg_3",
		[{ type: "text", text: SUMMARY }],
		T + 3,
	);
	const summaryMessage: FakeMessage = {
		...summary,
		info: { ...summary.info, summary: true, mode: "compaction", agent: "compaction" },
	};
	const messages = [user, before, compaction, summaryMessage];
	if (!options.continued) return messages;
	const resume: FakeMessage = {
		info: {
			id: "msg_5",
			sessionID: "ses_a",
			role: "user",
			time: { created: T + 4 },
			agent: "code",
		},
		parts: [
			{
				id: "msg_5_p",
				sessionID: "ses_a",
				messageID: "msg_5",
				type: "text",
				synthetic: true,
				text: "Continue if you have next steps.",
				metadata: { compaction_continue: true },
			},
		],
	};
	return [
		...messages,
		resume,
		assistantMessage("ses_a", "msg_6", "msg_5", [{ type: "text", text: REPLY }], T + 5),
	];
}

async function showChat(
	messages: FakeMessage[],
	chat: Partial<ChatSummary> = {},
	server = new FakeKiloServer(),
) {
	server.addChat({ id: "ses_a", directory: "/projects/app", title: "Chat", messages });
	await renderChat({
		server,
		pane: agentPane({ object: chatPaneObject("ses_a") }),
		chats: [chatSummary("ses_a", chat)],
	});
	await expect.element(page.getByText(QUESTION).first()).toBeInTheDocument();
	return page.getByTestId("chat-compaction-card");
}

describe("the compaction card", () => {
	it("says a compaction the person asked for was theirs", async () => {
		const card = await showChat(compactedChat({ auto: false }));

		await expect.element(card).toMatchTextContent(/You compacted the conversation/);
	});

	it("says an automatic compaction ran because the context was nearly full", async () => {
		const card = await showChat(compactedChat({ auto: true }, { continued: true }));

		await expect.element(card).toMatchTextContent(/context was nearly full/);
		await expect.element(page.getByText(REPLY)).toBeInTheDocument();
	});

	it("keeps the summary folded and out of the next reply until opened", async () => {
		const card = await showChat(compactedChat({ auto: true }, { continued: true }));
		await expect.element(card).toBeVisible();
		await expect.element(page.getByText(REPLY)).toBeVisible();
		await expect.element(page.getByText(SUMMARY)).not.toBeInTheDocument();

		const toggle = page.getByTestId("chat-compaction-summary-toggle");
		await toggle.click();

		await expect.element(page.getByText(SUMMARY)).toBeVisible();
		await expect.element(toggle).toHaveAttribute("aria-expanded", "true");
	});

	it("names the recent messages it kept word for word", async () => {
		const card = await showChat(compactedChat({ auto: true, tail_start_id: "msg_1" }));

		await expect
			.element(card)
			.toMatchTextContent(`Recent messages since “${QUESTION}” were kept word for word.`);
	});

	it("explains an overflow cut the reply off, with the provider's message", async () => {
		const card = await showChat(
			compactedChat({ auto: true, overflow: true }, { continued: true }),
			{
				activity: {
					status: "idle",
					pendingPermissionIds: [],
					pendingQuestionIds: [],
					lastOverflow: { message: OVERFLOW_MESSAGE, at: T + 1 },
				},
			},
		);

		await expect.element(card).toMatchTextContent(/context limit was reached/);
		await expect.element(card).toMatchTextContent(/cut off/);
		await expect.element(card).toMatchTextContent(OVERFLOW_MESSAGE);
	});

	it("leaves out an overflow message from after the compaction", async () => {
		const card = await showChat(compactedChat({ auto: true, overflow: true }), {
			activity: {
				status: "idle",
				pendingPermissionIds: [],
				pendingQuestionIds: [],
				lastOverflow: { message: OVERFLOW_MESSAGE, at: T + 10 },
			},
		});

		await expect.element(card).toMatchTextContent(/context limit was reached/);
		await expect.element(card).not.toMatchTextContent(OVERFLOW_MESSAGE);
	});

	it("shows the summary being written while Kilo compacts", async () => {
		const server = new FakeKiloServer();
		const messages = compactedChat({ auto: true });
		const summary = messages.at(-1)!;
		messages[messages.length - 1] = { ...summary, info: { ...summary.info, finish: undefined } };
		const card = await showChat(messages, {}, server);
		await vi.waitFor(() => expect(server.openStreams).toBe(1));

		server.emit("session.status", { sessionID: "ses_a", status: { type: "busy" } });

		await expect.element(card).toMatchTextContent(/Summarizing conversation…/);
		server.emit("message.updated", { info: { ...summary.info, finish: "stop" } });
		server.emit("session.status", { sessionID: "ses_a", status: { type: "idle" } });
		await expect.element(card).toMatchTextContent(/Conversation summarized/);
	});

	it("says a summary that never finished didn't finish", async () => {
		const messages = compactedChat({ auto: true });
		const summary = messages.at(-1)!;
		messages[messages.length - 1] = {
			...summary,
			info: { ...summary.info, finish: undefined },
			parts: [],
		};
		const card = await showChat(messages);

		await expect.element(card).toMatchTextContent(/Summarization didn't finish/);
		await expect.element(card).not.toMatchTextContent(/Conversation summarized/);
		await expect.element(card).not.toMatchTextContent(/messages were summarized/);
	});
});
