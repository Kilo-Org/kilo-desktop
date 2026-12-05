import { afterEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";

import { chatPaneObject } from "../../contracts";
import { agentPane, chatSummary } from "../../test/chat-host";
import { FakeKilo2Server, KILO2_BASE_URL } from "../../test/kilo2/fake-kilo2-server";
import { session } from "../../test/kilo2/fixtures";
import type { Turn } from "../../test/kilo2/turn";
import { longSession } from "../../test/long-session";
import { renderChat } from "../../test/render-chat";

afterEach(() => {
	vi.unstubAllGlobals();
});

const TURNS = 20;

const viewport = () => document.querySelector<HTMLElement>('[data-slot="thread-viewport"]')!;
const distanceFromBottom = () => {
	const element = viewport();
	return element.scrollHeight - element.clientHeight - element.scrollTop;
};
const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve));

/** Opens a long chat whose next reply is streaming; `stream` sends it more tokens. */
async function openStreamingChat() {
	const server = new FakeKilo2Server();
	server.addChat(session("ses_a", { title: "Long chat" }), longSession(TURNS));
	await renderChat({
		server,
		pane: agentPane({ object: chatPaneObject("ses_a") }),
		chats: [chatSummary("ses_a")],
	});
	await expect
		.element(page.getByText(`Final answer for turn ${TURNS}.`), { timeout: 15_000 })
		.toBeInTheDocument();
	await vi.waitFor(() => expect(server.openStreams).toBeGreaterThan(0));

	let live: Turn | undefined;
	server.replies.push((turn) => {
		live = turn;
	});
	// Prompted from another client: it anchors near the top like one sent here.
	const { username, password } = server.connection;
	await server.fetch(`${KILO2_BASE_URL}/api/session/ses_a/prompt`, {
		method: "POST",
		headers: {
			authorization: `Basic ${btoa(`${username}:${password}`)}`,
			"content-type": "application/json",
		},
		body: JSON.stringify({ text: "Go on" }),
	});
	await expect.element(page.getByText("Go on")).toBeInTheDocument();
	expect(live).toBeDefined();
	// The reply's text part is streamed by hand, a delta a frame, as kilo2 streams tokens.
	const assistantMessageID = live!.step().message.id;
	server.emit("session.text.started", { assistantMessageID, ordinal: 0 }, "ses_a");
	server.emit(
		"session.text.delta",
		{ assistantMessageID, ordinal: 0, delta: "Streaming" },
		"ses_a",
	);
	await expect.element(page.getByText("Streaming")).toBeInTheDocument();

	let delta = 0;
	/** Streams `count` tokens a frame apart, every 20th starting a paragraph. */
	const stream = async (count: number) => {
		for (let index = 0; index < count; index += 1, delta += 1) {
			server.emit(
				"session.text.delta",
				{
					assistantMessageID,
					ordinal: 0,
					delta: delta % 20 === 19 ? "\n\nNext paragraph" : ` word${delta}`,
				},
				"ses_a",
			);
			await nextFrame();
		}
	};
	return { stream };
}

const promptTop = () => {
	const prompt = [...viewport().querySelectorAll<HTMLElement>('[data-scroll-anchor="true"]')].at(
		-1,
	)!;
	return prompt.getBoundingClientRect().top - viewport().getBoundingClientRect().top;
};

describe("a streamed reply", () => {
	it("settles the new turn near the top, follows the live edge once it fills the viewport, and yields when scrolled up", async () => {
		const { stream } = await openStreamingChat();
		await vi.waitFor(() => expect(promptTop()).toBeLessThan(170));

		await stream(120);
		await vi.waitFor(() => expect(distanceFromBottom()).toBeLessThan(2));
		await expect
			.element(page.getByTestId("chat-scroll-to-bottom"))
			.toHaveAttribute("data-active", "false");

		// Scrolling away releases follow-output and activates the jump button.
		await userEvent.wheel(viewport(), { direction: "up", times: 6 });
		await vi.waitFor(() => expect(distanceFromBottom()).toBeGreaterThan(100));
		for (let frame = 0; frame < 5; frame += 1) await nextFrame();
		const away = viewport().scrollTop;
		await stream(20);
		for (let frame = 0; frame < 5; frame += 1) await nextFrame();

		expect(Math.abs(viewport().scrollTop - away)).toBeLessThan(2);
		await expect
			.element(page.getByTestId("chat-scroll-to-bottom"))
			.toHaveAttribute("data-active", "true");
	});

	it("keeps the last message clear of the docked composer at the end", async () => {
		const { stream } = await openStreamingChat();
		await stream(120);

		const composer = document.querySelector<HTMLElement>("[data-qa-id='kilo-composer-dock']")!;
		const lastMessage = [...document.querySelectorAll<HTMLElement>("[data-message-id]")].at(-1)!;
		await vi.waitFor(() => {
			expect(distanceFromBottom()).toBeLessThan(2);
			expect(lastMessage.getBoundingClientRect().bottom).toBeLessThanOrEqual(
				composer.getBoundingClientRect().top,
			);
		});
	});

	it("shows a streaming caret only on the actively streaming text part of a multi-step turn", async () => {
		const server = new FakeKilo2Server();
		server.addChat(session("ses_a", { title: "Multi-step" }), []);
		await renderChat({
			server,
			pane: agentPane({ object: chatPaneObject("ses_a") }),
			chats: [chatSummary("ses_a")],
		});
		await vi.waitFor(() => expect(server.openStreams).toBeGreaterThan(0));

		let live: Turn | undefined;
		server.replies.push((turn) => {
			live = turn;
		});
		const { username, password } = server.connection;
		await server.fetch(`${KILO2_BASE_URL}/api/session/ses_a/prompt`, {
			method: "POST",
			headers: {
				authorization: `Basic ${btoa(`${username}:${password}`)}`,
				"content-type": "application/json",
			},
			body: JSON.stringify({ text: "Run the steps" }),
		});
		await expect.element(page.getByText("Run the steps")).toBeInTheDocument();

		// Step 1 finishes text + tool, Step 2 finishes text + tool, Step 3 is actively streaming text.
		live!.step().text("Step 1 note.").tool("read", { path: "a.ts" }, "ok").end();
		live!
			.step()
			.text("Step 2 note.")
			.tool("edit", { path: "a.ts", oldString: "a", newString: "b" }, "ok")
			.end();
		const step3 = live!.step();
		const step3Id = step3.message.id;
		server.emit("session.text.started", { assistantMessageID: step3Id, ordinal: 0 }, "ses_a");
		server.emit(
			"session.text.delta",
			{ assistantMessageID: step3Id, ordinal: 0, delta: "Step 3 streaming now." },
			"ses_a",
		);
		await expect.element(page.getByText("Step 3 streaming now.")).toBeInTheDocument();

		const carets = () => [...document.querySelectorAll<HTMLElement>('[data-markdown="caret"]')];
		await vi.waitFor(() => expect(carets()).toHaveLength(1));
		expect(carets()[0]!.closest('[data-qa-id="chat-markdown"]')?.textContent).toContain(
			"Step 3 streaming now.",
		);

		// Once Step 3 finishes its text and starts a tool, no text block shows a pulsing caret.
		step3.call("read", { path: "b.ts" });
		await vi.waitFor(() => expect(carets()).toHaveLength(0));
	});
});
