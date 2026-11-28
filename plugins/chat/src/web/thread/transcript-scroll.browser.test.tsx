import type { SessionMessageInfo } from "@kilocode/client";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { page, userEvent } from "vitest/browser";

import { chatPaneObject } from "../../contracts";
import { agentPane, chatSummary } from "../../test/chat-host";
import { FakeKilo2Server } from "../../test/kilo2/fake-kilo2-server";
import {
	assistantMessage,
	idleMessage,
	session,
	text,
	userMessage,
} from "../../test/kilo2/fixtures";
import { longSession } from "../../test/long-session";
import { renderChat } from "../../test/render-chat";
import type { Turn } from "../../test/kilo2/turn";

afterEach(() => {
	vi.unstubAllGlobals();
});

const viewport = () => document.querySelector<HTMLElement>('[data-slot="thread-viewport"]')!;
const turn = (id: string) => viewport().querySelector<HTMLElement>(`[data-message-id="${id}"]`);
/** How far `element`'s top sits below the viewport's top edge. */
const offsetFromTop = (element: HTMLElement) =>
	element.getBoundingClientRect().top - viewport().getBoundingClientRect().top;
const distanceFromBottom = () => {
	const element = viewport();
	return element.scrollHeight - element.clientHeight - element.scrollTop;
};

const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve));
const shownTurns = () => [
	...viewport().querySelectorAll<HTMLElement>(
		'[data-slot="transcript-content"] > [data-message-id]',
	),
];

const LONG_ANSWER = "A long answer line.\n\n".repeat(80);

/** A finished turn: prompt `id` answered at length. */
const longTurn = (id: string, prompt: string): SessionMessageInfo[] => [
	userMessage(prompt, { id }),
	assistantMessage([text(LONG_ANSWER)], { finish: "stop", rawFinish: "stop" }),
	idleMessage(),
];

async function openChat(messages: SessionMessageInfo[]) {
	const server = new FakeKilo2Server();
	server.addChat(session("ses_a", { title: "Chat" }), messages);
	return renderChat({
		server,
		pane: agentPane({ object: chatPaneObject("ses_a") }),
		chats: [chatSummary("ses_a")],
	});
}

describe("the transcript's scroller", () => {
	it("reopens a saved chat at its last prompt, not the bottom", async () => {
		await openChat([...longTurn("msg_1", "First prompt"), ...longTurn("msg_2", "Last prompt")]);

		await vi.waitFor(() => {
			const last = turn("msg_2");
			expect(last).not.toBeNull();
			expect(offsetFromTop(last!)).toBeGreaterThanOrEqual(0);
			expect(offsetFromTop(last!)).toBeLessThan(170);
		});
		expect(distanceFromBottom()).toBeGreaterThan(100);
	});

	it("settles a prompt sent from this window near the top, below a peek of the turn before", async () => {
		await openChat([...longTurn("msg_1", "First prompt"), ...longTurn("msg_2", "Last prompt")]);
		await expect.element(page.getByText("Last prompt")).toBeVisible();

		await page.getByTestId("kilo-composer-input").click();
		await userEvent.keyboard("A new question");
		await userEvent.keyboard("{Enter}");

		const sent = () =>
			[...viewport().querySelectorAll<HTMLElement>('[data-scroll-anchor="true"]')].find((item) =>
				item.textContent?.includes("A new question"),
			);
		await vi.waitFor(() => {
			const item = sent();
			expect(item).toBeDefined();
			expect(offsetFromTop(item!)).toBeGreaterThan(0);
			expect(offsetFromTop(item!)).toBeLessThan(170);
		});
	});

	it("holds the sent turn at the top while its reply streams past the viewport", async () => {
		const host = await openChat([...longTurn("msg_1", "First prompt")]);
		await expect.element(page.getByText("First prompt")).toBeVisible();
		let turn: Turn | undefined;
		host.server.replies.push((running: Turn) => {
			turn = running;
		});

		await page.getByTestId("kilo-composer-input").click();
		await userEvent.keyboard("A new question");
		await userEvent.keyboard("{Enter}");
		const sent = () =>
			[...viewport().querySelectorAll<HTMLElement>('[data-scroll-anchor="true"]')].find((item) =>
				item.textContent?.includes("A new question"),
			);
		await vi.waitFor(() => expect(offsetFromTop(sent()!)).toBeLessThan(170));
		const settled = offsetFromTop(sent()!);

		await vi.waitFor(() => expect(turn).toBeDefined());
		const lines = Array.from({ length: 60 }, (_, line) => `Streamed line ${line}.\n\n`);
		turn!.step().text(lines.join(""), { deltas: lines });
		await expect.element(page.getByText("Streamed line 59.")).toBeInTheDocument();
		for (let frame = 0; frame < 10; frame += 1) await nextFrame();

		expect(distanceFromBottom()).toBeGreaterThan(200);
		expect(offsetFromTop(sent()!)).toBeCloseTo(settled, -1);
		turn!.succeed();
	});

	it("never paints the held turn out of place when its reply shrinks", async () => {
		const host = await openChat([...longTurn("msg_1", "First prompt")]);
		await expect.element(page.getByText("First prompt")).toBeVisible();
		let running: Turn | undefined;
		host.server.replies.push((next: Turn) => {
			running = next;
		});
		await page.getByTestId("kilo-composer-input").click();
		await userEvent.keyboard("A new question");
		await userEvent.keyboard("{Enter}");
		await vi.waitFor(() => expect(running).toBeDefined());
		const sent = () =>
			[...viewport().querySelectorAll<HTMLElement>('[data-scroll-anchor="true"]')].find((item) =>
				item.textContent?.includes("A new question"),
			)!;
		const step = running!.step();
		// A thought still streaming shows open; ending it folds it away.
		const thought = "Thinking about it at length.\n\n".repeat(12);
		const assistantMessageID = step.message.id;
		host.server.emit("session.reasoning.started", { assistantMessageID, ordinal: 0 }, "ses_a");
		host.server.emit(
			"session.reasoning.delta",
			{ assistantMessageID, ordinal: 0, delta: thought },
			"ses_a",
		);
		await expect.element(page.getByText("Thinking about it at length.").first()).toBeVisible();
		for (let frame = 0; frame < 5; frame += 1) await nextFrame();
		const settled = offsetFromTop(sent());

		// Created after the transcript's own observers, so it reads what is painted.
		const painted: number[] = [];
		const content = viewport().querySelector('[data-slot="transcript-content"]')!;
		const observer = new ResizeObserver(() => painted.push(offsetFromTop(sent())));
		observer.observe(content);
		onTestFinished(() => observer.disconnect());
		// The thought folds into the activity row as it ends and the step moves on to a tool.
		host.server.emit(
			"session.reasoning.ended",
			{ assistantMessageID, ordinal: 0, text: thought },
			"ses_a",
		);
		step.call("read", { path: "/a.ts" });
		const tall = sent().offsetHeight;
		await vi.waitFor(() => expect(sent().offsetHeight).toBeLessThan(tall - 100));
		for (let frame = 0; frame < 5; frame += 1) await nextFrame();

		expect(painted.length).toBeGreaterThan(0);
		// Within the spacer's whole-pixel rounding; the bug painted it about 100px lower.
		for (const offset of painted) expect(Math.abs(offset - settled)).toBeLessThanOrEqual(2);
	});

	it("never paints a later held turn out of place after the reader scrolled during an earlier one", async () => {
		const host = await openChat([...longTurn("msg_1", "First prompt")]);
		await expect.element(page.getByText("First prompt")).toBeVisible();
		let running: Turn | undefined;
		host.server.replies.push((next: Turn) => {
			running = next;
		});
		// The reader scrolled during an earlier reply.
		await userEvent.wheel(viewport(), { direction: "up", times: 2 });
		await userEvent.wheel(viewport(), { direction: "down", times: 2 });
		await page.getByTestId("kilo-composer-input").click();
		await userEvent.keyboard("A new question");
		await userEvent.keyboard("{Enter}");
		await vi.waitFor(() => expect(running).toBeDefined());
		const sent = () =>
			[...viewport().querySelectorAll<HTMLElement>('[data-scroll-anchor="true"]')].find((item) =>
				item.textContent?.includes("A new question"),
			)!;
		const step = running!.step();
		// A thought still streaming shows open; ending it folds it away.
		const thought = "Thinking about it at length.\n\n".repeat(12);
		const assistantMessageID = step.message.id;
		host.server.emit("session.reasoning.started", { assistantMessageID, ordinal: 0 }, "ses_a");
		host.server.emit(
			"session.reasoning.delta",
			{ assistantMessageID, ordinal: 0, delta: thought },
			"ses_a",
		);
		await expect.element(page.getByText("Thinking about it at length.").first()).toBeVisible();
		for (let frame = 0; frame < 5; frame += 1) await nextFrame();
		const settled = offsetFromTop(sent());

		// Created after the transcript's own observers, so it reads what is painted.
		const painted: number[] = [];
		const content = viewport().querySelector('[data-slot="transcript-content"]')!;
		const observer = new ResizeObserver(() => painted.push(offsetFromTop(sent())));
		observer.observe(content);
		onTestFinished(() => observer.disconnect());
		// The thought folds into the activity row as it ends and the step moves on to a tool.
		host.server.emit(
			"session.reasoning.ended",
			{ assistantMessageID, ordinal: 0, text: thought },
			"ses_a",
		);
		step.call("read", { path: "/a.ts" });
		const tall = sent().offsetHeight;
		await vi.waitFor(() => expect(sent().offsetHeight).toBeLessThan(tall - 100));
		for (let frame = 0; frame < 5; frame += 1) await nextFrame();

		expect(painted.length).toBeGreaterThan(0);
		// Within the spacer's whole-pixel rounding; the bug painted it about 100px lower.
		for (const offset of painted) expect(Math.abs(offset - settled)).toBeLessThanOrEqual(2);
	});

	it("stays at the end without growing a gap when a reply shrinks after the reader scrolled there", async () => {
		const host = await openChat([...longTurn("msg_1", "First prompt")]);
		await expect.element(page.getByText("First prompt")).toBeVisible();
		let running: Turn | undefined;
		host.server.replies.push((next: Turn) => {
			running = next;
		});
		await page.getByTestId("kilo-composer-input").click();
		await userEvent.keyboard("A new question");
		await userEvent.keyboard("{Enter}");
		await vi.waitFor(() => expect(running).toBeDefined());
		const step = running!.step();
		const thought = "Thinking about it at length.\n\n".repeat(12);
		const assistantMessageID = step.message.id;
		host.server.emit("session.reasoning.started", { assistantMessageID, ordinal: 0 }, "ses_a");
		host.server.emit(
			"session.reasoning.delta",
			{ assistantMessageID, ordinal: 0, delta: thought },
			"ses_a",
		);
		await expect.element(page.getByText("Thinking about it at length.").first()).toBeVisible();

		// The reader scrolls to the end.
		await userEvent.wheel(viewport(), { direction: "down", times: 10 });
		await vi.waitFor(() => expect(distanceFromBottom()).toBeLessThan(2));
		const spacer = viewport().querySelector<HTMLElement>("[data-message-scroller-spacer]")!;
		const before = spacer.hidden ? 0 : spacer.offsetHeight;

		// The thought folds away and the answer arrives.
		host.server.emit(
			"session.reasoning.ended",
			{ assistantMessageID, ordinal: 0, text: thought },
			"ses_a",
		);
		step.text("The answer.");
		running!.succeed();
		await expect.element(page.getByText("The answer.")).toBeInTheDocument();
		for (let frame = 0; frame < 30; frame += 1) await nextFrame();

		expect(spacer.hidden ? 0 : spacer.offsetHeight).toBeLessThanOrEqual(before);
		expect(distanceFromBottom()).toBeLessThan(2);
	});

	it("stays at the end without growing a gap when a reply shrinks after the reader jumped there", async () => {
		const host = await openChat([...longTurn("msg_1", "First prompt")]);
		await expect.element(page.getByText("First prompt")).toBeVisible();
		let running: Turn | undefined;
		host.server.replies.push((next: Turn) => {
			running = next;
		});
		await page.getByTestId("kilo-composer-input").click();
		await userEvent.keyboard("A new question");
		await userEvent.keyboard("{Enter}");
		await vi.waitFor(() => expect(running).toBeDefined());
		const step = running!.step();
		const thought = "Thinking about it at length.\n\n".repeat(12);
		const assistantMessageID = step.message.id;
		host.server.emit("session.reasoning.started", { assistantMessageID, ordinal: 0 }, "ses_a");
		host.server.emit(
			"session.reasoning.delta",
			{ assistantMessageID, ordinal: 0, delta: thought },
			"ses_a",
		);
		await expect.element(page.getByText("Thinking about it at length.").first()).toBeVisible();

		// The reader jumps to the end.
		await page.getByTestId("chat-scroll-to-bottom").click();
		await vi.waitFor(() => expect(distanceFromBottom()).toBeLessThan(2));
		const spacer = viewport().querySelector<HTMLElement>("[data-message-scroller-spacer]")!;
		const before = spacer.hidden ? 0 : spacer.offsetHeight;

		// The thought folds away and the answer arrives.
		host.server.emit(
			"session.reasoning.ended",
			{ assistantMessageID, ordinal: 0, text: thought },
			"ses_a",
		);
		step.text("The answer.");
		running!.succeed();
		await expect.element(page.getByText("The answer.")).toBeInTheDocument();
		for (let frame = 0; frame < 30; frame += 1) await nextFrame();

		expect(spacer.hidden ? 0 : spacer.offsetHeight).toBeLessThanOrEqual(before);
		expect(distanceFromBottom()).toBeLessThan(2);
	});

	it("lets go of the sent turn when the reader drags the scrollbar to the end", async () => {
		const host = await openChat([...longTurn("msg_1", "First prompt")]);
		await expect.element(page.getByText("First prompt")).toBeVisible();
		let running: Turn | undefined;
		host.server.replies.push((next: Turn) => {
			running = next;
		});
		await page.getByTestId("kilo-composer-input").click();
		await userEvent.keyboard("A new question");
		await userEvent.keyboard("{Enter}");
		await vi.waitFor(() => expect(running).toBeDefined());
		const assistantMessageID = running!.step().message.id;
		host.server.emit("session.text.started", { assistantMessageID, ordinal: 0 }, "ses_a");
		const stream = async (lines: number, from: number) => {
			for (let line = from; line < from + lines; line += 1) {
				host.server.emit(
					"session.text.delta",
					{ assistantMessageID, ordinal: 0, delta: `Streamed line ${line}.\n\n` },
					"ses_a",
				);
				await nextFrame();
			}
		};
		await stream(40, 0);
		await vi.waitFor(() => expect(distanceFromBottom()).toBeGreaterThan(200));

		// A scrollbar drag: a press on the viewport itself, then the position moves; no wheel.
		viewport().dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
		viewport().scrollTop = viewport().scrollHeight;
		await vi.waitFor(() => expect(distanceFromBottom()).toBeLessThan(2));
		const atEnd = viewport().scrollTop;
		await stream(10, 40);
		for (let frame = 0; frame < 10; frame += 1) await nextFrame();

		const spacer = viewport().querySelector<HTMLElement>("[data-message-scroller-spacer]")!;
		expect(spacer.hidden ? 0 : spacer.offsetHeight).toBe(0);
		expect(viewport().scrollTop).toBeGreaterThanOrEqual(atEnd - 1);
	});

	it("never changes what shows above a sent prompt as the send is accepted", async () => {
		const host = await openChat([
			...longTurn("msg_1", "First prompt"),
			...longTurn("msg_2", "Last prompt"),
		]);
		await expect.element(page.getByText("Last prompt")).toBeVisible();
		host.server.replies.push(() => undefined);
		const above = () => {
			const sent = [
				...viewport().querySelectorAll<HTMLElement>('[data-scroll-anchor="true"]'),
			].find((item) => item.textContent?.includes("A new question"));
			return sent ? (sent.previousElementSibling as HTMLElement).dataset["messageId"] : undefined;
		};

		await page.getByTestId("kilo-composer-input").click();
		await userEvent.keyboard("A new question");
		await userEvent.keyboard("{Enter}");
		const seen = new Set<string>();
		for (let frame = 0; frame < 60; frame += 1) {
			const id = above();
			if (id !== undefined) seen.add(id);
			await nextFrame();
		}

		expect([...seen]).toHaveLength(1);
		expect([...seen][0]).toMatch(/^divider:/u);
	});

	it("settles a sent prompt with the end of the turn above's answer in view, at its real size", async () => {
		await openChat([
			...longTurn("msg_1", "First prompt"),
			userMessage("Last prompt", { id: "msg_2" }),
			assistantMessage([text("The short last answer.")], { finish: "stop", rawFinish: "stop" }),
			idleMessage(),
		]);
		await expect.element(page.getByText("The short last answer.")).toBeVisible();

		await page.getByTestId("kilo-composer-input").click();
		await userEvent.keyboard("A new question");
		await userEvent.keyboard("{Enter}");
		const sent = () =>
			[...viewport().querySelectorAll<HTMLElement>('[data-scroll-anchor="true"]')].find((item) =>
				item.textContent?.includes("A new question"),
			);
		await vi.waitFor(() => expect(Math.abs(offsetFromTop(sent()!) - 148)).toBeLessThan(2));

		const above = turn("msg_2")!;
		const rows = [...above.children].reduce(
			(sum, row) => sum + (row as HTMLElement).offsetHeight,
			0,
		);
		expect(above.offsetHeight).toBe(rows);
		const answer = page.getByText("The short last answer.").element();
		// Clear of the transcript's 24px top fade.
		expect(answer.getBoundingClientRect().top).toBeGreaterThanOrEqual(
			viewport().getBoundingClientRect().top + 24,
		);
	});

	it("hides the turn above's action buttons at once when a prompt is sent", async () => {
		await openChat([...longTurn("msg_1", "First prompt"), ...longTurn("msg_2", "Last prompt")]);
		await expect.element(page.getByText("Last prompt")).toBeVisible();
		const bars = () => [
			...turn("msg_2")!.querySelectorAll<HTMLElement>(
				'[data-slot="assistant-action-bar"], [data-slot="user-action-bar"]',
			),
		];
		expect(bars().length).toBeGreaterThan(0);

		await page.getByTestId("kilo-composer-input").click();
		await userEvent.keyboard("A new question");
		await userEvent.keyboard("{Enter}");
		await expect.element(page.getByText("A new question")).toBeInTheDocument();

		// The scroller moves the sent prompt up past them: a fade-out would show them going.
		for (const bar of bars()) expect(getComputedStyle(bar).opacity).toBe("0");
	});

	it("keeps the turn above a sent prompt built and laid out, so it doesn't flash", async () => {
		const host = await openChat([
			...longTurn("msg_1", "First prompt"),
			...longTurn("msg_2", "Last prompt"),
		]);
		await expect.element(page.getByText("Last prompt")).toBeVisible();
		const above = turn("msg_2")!;
		const row = above.firstElementChild!;
		host.server.replies.push(() => undefined);

		await page.getByTestId("kilo-composer-input").click();
		await userEvent.keyboard("A new question");
		await userEvent.keyboard("{Enter}");
		await expect.element(page.getByText("A new question")).toBeInTheDocument();
		for (let frame = 0; frame < 5; frame += 1) await nextFrame();

		expect(above.firstElementChild).toBe(row);
		expect(getComputedStyle(above).contentVisibility).toBe("visible");
	});

	it("leaves no room past the reply when the reader scrolled while it streamed", async () => {
		const host = await openChat([...longTurn("msg_1", "First prompt")]);
		await expect.element(page.getByText("First prompt")).toBeVisible();
		let running: Turn | undefined;
		host.server.replies.push((next: Turn) => {
			running = next;
		});
		await page.getByTestId("kilo-composer-input").click();
		await userEvent.keyboard("A new question");
		await userEvent.keyboard("{Enter}");
		await vi.waitFor(() => expect(running).toBeDefined());
		const step = running!.step();

		// The reader scrolls while the reply is still short, then it grows past the viewport.
		await userEvent.wheel(viewport(), { direction: "down", times: 2 });
		const lines = Array.from({ length: 60 }, (_, line) => `Streamed line ${line}.\n\n`);
		step.text(lines.join(""), { deltas: lines });
		running!.succeed();
		await expect.element(page.getByText("Streamed line 59.")).toBeInTheDocument();
		for (let frame = 0; frame < 5; frame += 1) await nextFrame();

		const spacer = viewport().querySelector<HTMLElement>("[data-message-scroller-spacer]")!;
		expect(spacer.offsetHeight).toBe(0);
	});

	it("jumps to the latest reply from the button once the reader scrolls away", async () => {
		await openChat([...longTurn("msg_1", "First prompt"), ...longTurn("msg_2", "Last prompt")]);
		const button = page.getByTestId("chat-scroll-to-bottom");
		await vi.waitFor(() => expect(distanceFromBottom()).toBeGreaterThan(100));

		await expect.element(button).toHaveAttribute("data-active", "true");
		await button.click();

		await vi.waitFor(() => expect(distanceFromBottom()).toBeLessThan(2));
		await expect.element(button).toHaveAttribute("data-active", "false");
	});

	it("keeps the reader's place while older history shows above", async () => {
		await openChat(longSession(60));
		await expect
			.element(page.getByText("Final answer for turn 60."), { timeout: 15_000 })
			.toBeInTheDocument();
		const firstShown = () =>
			viewport().querySelector<HTMLElement>(
				'[data-slot="transcript-content"] > [data-message-id]',
			)!;
		const reading = firstShown();
		const shownBefore = reading.dataset["messageId"];

		// The reader's own scroll (a wheel), straight to the top.
		viewport().dispatchEvent(new WheelEvent("wheel", { deltaY: -100, bubbles: true }));
		viewport().scrollTop = 0;
		const before = offsetFromTop(reading);

		await vi.waitFor(() => expect(firstShown().dataset["messageId"]).not.toBe(shownBefore));
		await vi.waitFor(() => expect(offsetFromTop(reading)).toBeCloseTo(before, -1));
	});

	it("never grows room past the end while the reader keeps scrolling there on a scaled display", async () => {
		await openChat([...longTurn("msg_1", "First prompt"), ...longTurn("msg_2", "Last prompt")]);
		await expect.element(page.getByText("Last prompt")).toBeVisible();
		await userEvent.wheel(viewport(), { direction: "down", times: 80 });
		const spacer = viewport().querySelector<HTMLElement>("[data-message-scroller-spacer]")!;
		const room = () => (spacer.hidden ? 0 : spacer.offsetHeight);
		await vi.waitFor(() => expect(distanceFromBottom()).toBeLessThan(2));
		const ended = () =>
			new Promise((resolve) => viewport().addEventListener("scrollend", resolve, { once: true }));
		// On a scaled display the position reads a fraction past the end (6510 of 6509).
		const native = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTop")!;
		Object.defineProperty(viewport(), "scrollTop", {
			configurable: true,
			get() {
				return native.get!.call(this) + 0.5;
			},
			set(value: number) {
				native.set!.call(this, value);
			},
		});
		const before = room();

		for (let round = 0; round < 15; round += 1) {
			const settled = ended();
			await userEvent.wheel(viewport(), { direction: "down", times: 3 });
			viewport().dispatchEvent(new Event("scrollend"));
			await settled;
			for (let frame = 0; frame < 3; frame += 1) await nextFrame();
		}

		expect(room()).toBeLessThanOrEqual(before);
	});

	it("builds older turns only as the reader nears them", async () => {
		await openChat(longSession(30));
		await expect
			.element(page.getByText("Final answer for turn 30."), { timeout: 15_000 })
			.toBeInTheDocument();
		await expect.poll(() => shownTurns().length).toBeGreaterThan(10);
		const oldest = shownTurns()[0]!;
		expect(oldest.childElementCount).toBe(0);

		viewport().dispatchEvent(new WheelEvent("wheel", { deltaY: -100, bubbles: true }));
		viewport().scrollTop = 0;

		await vi.waitFor(() => expect(oldest.childElementCount).toBeGreaterThan(0));
	});

	it("lands a jump far up on a turn not built yet at the top of the viewport", async () => {
		await page.viewport(1200, 800);
		onTestFinished(() => page.viewport(414, 896));
		await openChat(longSession(30));
		await expect
			.element(page.getByText("Final answer for turn 30."), { timeout: 15_000 })
			.toBeInTheDocument();
		await expect.poll(() => shownTurns().length).toBeGreaterThan(10);
		const target = shownTurns().find((item) => item.dataset["messageId"]?.endsWith("_u"))!;
		expect(target.childElementCount).toBe(0);
		const number = /^msg_(\d+)_u$/u.exec(target.dataset["messageId"]!)![1];

		await page
			.getByRole("navigation", { name: "Conversation map" })
			.getByRole("button", { name: `Question ${number}: what does login do?` })
			.click();

		await vi.waitFor(
			() => {
				expect(target.childElementCount).toBeGreaterThan(0);
				expect(Math.abs(offsetFromTop(target))).toBeLessThan(10);
			},
			{ timeout: 5_000 },
		);
		for (let frame = 0; frame < 10; frame += 1) await nextFrame();
		expect(Math.abs(offsetFromTop(target))).toBeLessThan(10);
	});
});
