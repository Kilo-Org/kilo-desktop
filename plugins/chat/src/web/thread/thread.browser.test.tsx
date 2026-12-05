import type { SessionMessageAssistant, SessionMessageInfo } from "@kilocode/client";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { page, userEvent } from "vitest/browser";

import type { AccountState } from "@kilo-desktop/plugin-core/contracts";

import { chatPaneObject, MEDIA_PANE_KIND, mediaPaneId } from "../../contracts";
import { agentPane, chatSummary } from "../../test/chat-host";
import { longSession } from "../../test/long-session";
import { renderChat } from "../../test/render-chat";
import { SIGNED_OUT } from "../../test/kernel-harness";
import { FakeKilo2Server } from "../../test/kilo2/fake-kilo2-server";
import {
	assistantMessage,
	idleMessage,
	reasoning,
	session,
	text,
	tool,
	userMessage,
} from "../../test/kilo2/fixtures";
import { button, expandUntil, turnWork } from "../../test/transcript";

afterEach(() => {
	vi.unstubAllGlobals();
});

async function showChat(messages: SessionMessageInfo[], options: { identity?: AccountState } = {}) {
	const server = new FakeKilo2Server();
	server.addChat(session("ses_a", { title: "Chat" }), messages);
	return renderChat({
		server,
		pane: agentPane({ object: chatPaneObject("ses_a") }),
		chats: [chatSummary("ses_a")],
		...options,
	});
}

function pngDataUrl(width: number, height: number): string {
	const canvas = document.createElement("canvas");
	canvas.width = width;
	canvas.height = height;
	return canvas.toDataURL("image/png");
}

/** A finished turn answering with `content`. */
const answer = (
	content: SessionMessageAssistant["content"],
	patch: Partial<SessionMessageAssistant> = {},
): SessionMessageInfo[] => [
	assistantMessage(content, { finish: "stop", rawFinish: "stop", ...patch }),
	idleMessage(),
];

/** A prompt carrying an inline PNG named shot.png. */
const promptWithImage = (prompt: string, dataUrl: string) =>
	userMessage(prompt, {
		files: [
			{
				data: dataUrl.slice(dataUrl.indexOf(",") + 1),
				mime: "image/png",
				source: { type: "inline" },
				name: "shot.png",
			},
		],
	});

describe("the transcript", () => {
	it("renders code blocks with a copy button", async () => {
		const host = await showChat([
			userMessage("Show me"),
			...answer([text("Run `pnpm test`:\n\n```sh\npnpm test\n```\n")]),
		]);

		await expect.element(page.getByText("sh", { exact: true })).toBeVisible();
		await page.getByRole("button", { name: "Copy code" }).click();

		await vi.waitFor(() => expect(host.copied).toContain("pnpm test\n"));
	});

	it("renders a Mermaid fence as a diagram and copies its source", async () => {
		const host = await showChat([
			userMessage("Draw it"),
			...answer([text("```mermaid\nflowchart TD\n  A --> B\n```\n")]),
		]);

		await expect.element(page.getByTestId("markdown-mermaid-expand")).toBeVisible();
		expect(document.querySelector('[data-markdown="mermaid"] svg')).not.toBeNull();
		await page.getByRole("button", { name: "Copy code" }).click();
		await vi.waitFor(() => expect(host.copied.at(-1)).toContain("flowchart TD"));
	});

	it("folds reasoning under a disclosure", async () => {
		await showChat([
			userMessage("Think"),
			...answer([reasoning("Weighing the options"), text("Done.")]),
		]);

		await expect.element(page.getByText("Done.")).toBeVisible();
		expect(document.body.textContent).not.toContain("Weighing the options");

		await expandUntil([turnWork, button("Thought")], () =>
			expect(page.getByText("Weighing the options").element()).toBeVisible(),
		);
	});

	it("shows each tool call's state", async () => {
		await showChat([
			userMessage("Go"),
			...answer([
				tool("shell", { command: "make" }, { error: { type: "tool", message: "exit 2" } }),
				tool("github_list_issues", {}, "[]"),
			]),
		]);

		await expandUntil([turnWork, button("2 tools used")], () =>
			expect(page.getByRole("button", { name: "Ran make" }).element()).toBeVisible(),
		);
		await expect.element(page.getByRole("button", { name: "Github List issues" })).toBeVisible();
	});

	it("copies a reply", async () => {
		const host = await showChat([userMessage("Summarize"), ...answer([text("A short summary.")])]);
		await expect.element(page.getByText("A short summary.")).toBeVisible();

		const copy = document.querySelector<HTMLButtonElement>(
			'[data-role="assistant"] [data-qa-id="chat-message-copy"]',
		);
		copy!.click();

		await vi.waitFor(() => expect(host.copied).toContain("A short summary."));
	});

	it("explains a reply that ended in an error", async () => {
		const error = {
			type: "APIError",
			message: 'Gateway said {"error":{"code":"PAID_MODEL_AUTH_REQUIRED"}}',
		};
		await showChat(
			[
				userMessage("Go"),
				assistantMessage([], { finish: "error", error }),
				idleMessage("failed", error),
			],
			{ identity: SIGNED_OUT },
		);

		await expect
			.element(page.getByTestId("chat-message-error"))
			.toHaveTextContent("You need to connect to Kilo to use this model");
	});

	it("notes a reply the person stopped", async () => {
		await showChat([
			userMessage("Go", { time: { created: 1_000 } }),
			assistantMessage([text("Partial")], {
				finish: "stop",
				rawFinish: "stop",
				time: { created: 1_500, completed: 4_000 },
			}),
			idleMessage("interrupted"),
		]);

		await expect
			.element(page.getByTestId("kilo-turn-stopped"))
			.toHaveTextContent("You stopped after 3s");
	});

	it("shows a running turn's live reasoning and tools", async () => {
		const host = await showChat([userMessage("Go")]);
		await expect.element(page.getByText("Go")).toBeVisible();
		await vi.waitFor(() => expect(host.server.openStreams).toBe(1));

		const turn = host.server.startTurn("ses_a");
		const step = turn.step().reasoning("Thinking it through");
		const grep = step.call("grep", { pattern: "login" });

		await expect
			.element(page.getByRole("button", { name: "Searching the codebase" }))
			.toBeVisible();
		grep.succeed("Found 2 matches");
		turn.succeed();
		await expect.element(page.getByTestId("kilo-turn-work-toggle")).toBeVisible();
	});

	it("shows a sent image", async () => {
		await showChat([promptWithImage("Look", "data:image/png;base64,iVBORw0KGgo=")]);

		await expect.element(page.getByRole("button", { name: "Image attachment" })).toBeVisible();
	});

	it("opens a sent image and the reply's diagram in one viewer", async () => {
		const host = await showChat([
			promptWithImage("Draw this", pngDataUrl(40, 20)),
			...answer([text("```mermaid\nflowchart TD\n  A --> B\n```\n")]),
		]);
		await expect.element(page.getByTestId("markdown-mermaid-expand")).toBeVisible();

		await page.getByRole("button", { name: "Image attachment" }).click();

		const viewer = page.getByTestId("chat-media-pane");
		await expect.element(viewer.getByRole("heading", { name: "shot.png" })).toBeVisible();
		await expect.element(viewer.getByTestId("media-lightbox-counter")).toHaveTextContent("1 / 2");
		expect(document.querySelector('[role="dialog"]')).toBeNull();
		expect(host.sessions.calls.open).toHaveBeenLastCalledWith(
			expect.objectContaining({
				kind: MEDIA_PANE_KIND,
				paneId: mediaPaneId("ses_a"),
				title: "shot.png",
				iconKey: "image",
			}),
		);

		await userEvent.keyboard("{ArrowRight}");
		await expect.element(viewer.getByRole("heading", { name: "Flowchart" })).toBeVisible();
		await expect.element(viewer.getByTestId("media-lightbox-counter")).toHaveTextContent("2 / 2");
		await viewer.getByTestId("chat-lightbox-copy-source").click();
		await vi.waitFor(() => expect(host.copied.at(-1)).toContain("flowchart TD"));

		// Opening another item from the chat reuses its viewer pane.
		await page.getByTestId("markdown-mermaid-expand").click();
		await expect.element(viewer.getByRole("heading", { name: "Flowchart" })).toBeVisible();
		expect(host.panes().panes.filter((pane) => pane.kind === MEDIA_PANE_KIND)).toHaveLength(1);
	});

	it("opens an unsent image on its own", async () => {
		await renderChat();
		const image = await (await fetch(pngDataUrl(40, 20))).blob();
		const transfer = new DataTransfer();
		transfer.items.add(new File([image], "draft.png", { type: "image/png" }));
		const dropzone = document.querySelector('[data-slot="composer-shell"]')!;
		for (const type of ["dragenter", "dragover", "drop"]) {
			dropzone.dispatchEvent(
				new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: transfer }),
			);
		}

		// Away from the tile's Remove button in its top corner.
		await page
			.getByRole("button", { name: "Image attachment" })
			.click({ position: { x: 8, y: 48 } });

		const viewer = page.getByTestId("chat-media-pane");
		await expect.element(viewer.getByRole("heading", { name: "draft.png" })).toBeVisible();
		expect(document.querySelector('[data-qa-id="media-lightbox-counter"]')).toBeNull();
		// The draft's blob URL is only this window's; the pane shows the file's own data.
		expect(
			document
				.querySelector('[data-qa-id="chat-media-pane"] [data-qa-id="media-lightbox-content"] img')
				?.getAttribute("src"),
		).toMatch(/^data:image\/png;base64,/u);
	});

	it("doesn't scroll a new chat, whose docked composer fits the pane", async () => {
		await renderChat();
		await expect.element(page.getByTestId("kilo-composer-dock")).toBeVisible();

		const viewport = document.querySelector<HTMLElement>('[data-slot="thread-viewport"]')!;
		expect(viewport.scrollHeight).toBe(viewport.clientHeight);
	});

	it("leaves the transcript's scrollbar gutters beside the docked composer to the scrollbar", async () => {
		// Classic scrollbars, as on Windows and Linux; headless Chromium's overlay ones take no gutter.
		// Chromium styles them only where `scrollbar-width` is unset, and the scroller sets it thin.
		const classicScrollbars = document.createElement("style");
		classicScrollbars.textContent =
			'[data-slot="thread-viewport"] { scrollbar-width: auto !important; scrollbar-color: auto !important; } ::-webkit-scrollbar { width: 12px; }';
		document.head.append(classicScrollbars);
		onTestFinished(() => classicScrollbars.remove());
		await renderChat();
		await expect.element(page.getByTestId("kilo-composer-dock")).toBeVisible();
		const viewport = document.querySelector<HTMLElement>('[data-slot="thread-viewport"]')!;
		const gutter = (viewport.offsetWidth - viewport.clientWidth) / 2;
		expect(gutter).toBeGreaterThan(0);
		viewport.scrollIntoView();

		const view = viewport.getBoundingClientRect();
		const composer = page.getByTestId("kilo-composer-dock").element().getBoundingClientRect();
		const midline = composer.top + composer.height / 2;
		await vi.waitFor(() => {
			expect(document.elementFromPoint(view.left + gutter / 2, midline)).toBe(viewport);
			expect(document.elementFromPoint(view.right - gutter / 2, midline)).toBe(viewport);
		});
	});

	it("keeps the same side inset on narrow panes with overlay and classic scrollbars", async () => {
		// Pin an explicit 0px scrollbar first so host OS classic-scrollbar
		// settings (e.g. macOS "Always") don't skew the overlay baseline.
		const scrollbarStyle = document.createElement("style");
		scrollbarStyle.textContent =
			'[data-slot="thread-viewport"] { scrollbar-width: none !important; }';
		document.head.append(scrollbarStyle);
		onTestFinished(() => scrollbarStyle.remove());

		await renderChat();
		await expect.element(page.getByTestId("kilo-composer-dock")).toBeVisible();
		const viewport = document.querySelector<HTMLElement>('[data-slot="thread-viewport"]')!;
		const composer = page.getByTestId("kilo-composer-dock").element();
		const content = document.querySelector<HTMLElement>('[data-slot="transcript-content"]')!;
		const measure = () => {
			const view = viewport.getBoundingClientRect();
			const dockRect = composer.getBoundingClientRect();
			const contentRect = content.getBoundingClientRect();
			return {
				composerLeft: Math.round(dockRect.left - view.left),
				composerRight: Math.round(view.right - dockRect.right),
				contentLeft: Math.round(contentRect.left - view.left),
				contentRight: Math.round(view.right - contentRect.right),
			};
		};

		await vi.waitFor(() => expect((viewport.offsetWidth - viewport.clientWidth) / 2).toBe(0));
		const overlay = measure();
		expect(overlay).toEqual({
			composerLeft: 16,
			composerRight: 16,
			contentLeft: 16,
			contentRight: 16,
		});

		scrollbarStyle.textContent =
			'[data-slot="thread-viewport"] { scrollbar-width: auto !important; scrollbar-color: auto !important; } ::-webkit-scrollbar { width: 12px; }';

		await vi.waitFor(() =>
			expect((viewport.offsetWidth - viewport.clientWidth) / 2).toBeGreaterThan(0),
		);
		await vi.waitFor(() => expect(measure()).toEqual(overlay));
	});

	it("removes an attachment before sending", async () => {
		await renderChat();
		const transfer = new DataTransfer();
		transfer.items.add(new File(["a,b"], "data.csv", { type: "text/csv" }));
		const dropzone = document.querySelector('[data-slot="composer-shell"]')!;
		for (const type of ["dragenter", "dragover", "drop"]) {
			dropzone.dispatchEvent(
				new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: transfer }),
			);
		}
		const remove = page.getByRole("button", { name: "Remove file" });
		await expect.element(remove).toBeInTheDocument();

		await remove.click();

		await expect.element(remove).not.toBeInTheDocument();
	});
});

describe("the conversation map", () => {
	const twoTurns = () => [
		userMessage("First prompt", { id: "msg_1" }),
		...answer([text("First answer")]),
		userMessage("Second prompt", { id: "msg_3" }),
		...answer([text("Second answer")]),
	];
	const rail = () => document.querySelector<HTMLElement>('[data-slot="conversation-map-rail"]');

	async function showWideChat(messages: SessionMessageInfo[]) {
		await page.viewport(1200, 800);
		onTestFinished(() => page.viewport(414, 896));
		return showChat(messages);
	}

	it("stays hidden for one user turn", async () => {
		await showWideChat([userMessage("First prompt"), ...answer([text("First answer")])]);
		await expect.element(page.getByText("First answer")).toBeVisible();

		expect(rail()).toBeNull();
	});

	it("marks each user turn from the second one on", async () => {
		await showWideChat(twoTurns());

		const map = page.getByRole("navigation", { name: "Conversation map" });
		await expect.element(map.getByRole("button", { name: "First prompt" })).toBeVisible();
		await expect.element(map.getByRole("button", { name: "Second prompt" })).toBeVisible();
	});

	it("spans the viewport edge to edge whatever width the OS scrollbar gutter has", async () => {
		await showWideChat(twoTurns());
		await vi.waitFor(() => expect(rail()).not.toBeNull());

		const viewport = document.querySelector<HTMLElement>('[data-slot="thread-viewport"]')!;
		await vi.waitFor(() => {
			const view = viewport.getBoundingClientRect();
			const box = rail()!.getBoundingClientRect();
			expect(box.left).toBeCloseTo(view.left, 0);
			expect(box.right).toBeCloseTo(view.right, 0);
		});
	});

	it("covers the whole history, and shows a turn not rendered yet when clicked", async () => {
		await showWideChat(longSession(60));
		const map = page.getByRole("navigation", { name: "Conversation map" });

		// The older turns come from the history read in the background, not the transcript.
		await expect
			.element(map.getByRole("button", { name: "Question 1: what does login do?" }), {
				timeout: 15_000,
			})
			.toBeInTheDocument();
		expect(document.querySelector('[data-message-id="msg_1_u"]')).toBeNull();

		(
			map.getByRole("button", { name: "Question 1: what does login do?" }).element() as HTMLElement
		).click();

		await vi.waitFor(() =>
			expect(document.querySelector('[data-message-id="msg_1_u"]')).not.toBeNull(),
		);
	});

	it("scrolls the viewport to the clicked turn", async () => {
		const long = "A long answer line.\n\n".repeat(80);
		await showWideChat([
			userMessage("First prompt", { id: "msg_1" }),
			...answer([text(long)]),
			userMessage("Second prompt", { id: "msg_3" }),
			...answer([text(long)]),
		]);
		const viewport = () => document.querySelector<HTMLElement>('[data-slot="thread-viewport"]')!;
		const first = () => viewport().querySelector<HTMLElement>('[data-message-id="msg_1"]')!;
		// The chat opens at its last prompt, its first turn's start scrolled away.
		await vi.waitFor(() =>
			expect(first().getBoundingClientRect().top).toBeLessThan(
				viewport().getBoundingClientRect().top - 100,
			),
		);

		await page
			.getByRole("navigation", { name: "Conversation map" })
			.getByRole("button", { name: "First prompt" })
			.click();
		await vi.waitFor(
			() =>
				expect(first().getBoundingClientRect().top).toBeCloseTo(
					viewport().getBoundingClientRect().top,
					-1,
				),
			{ timeout: 3_000 },
		);
	});
});
