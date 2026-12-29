import { afterEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";

import type { PluginEntry } from "@kilo-desktop/kernel";

import {
	chatPaneObject,
	ReplyHighlight,
	type ReplyHighlightContext,
	type ReplyHighlightSource,
	type ReplyHighlightTarget,
} from "../../contracts";
import { agentPane, chatSummary } from "../../test/chat-host";
import { assistantMessage, FakeKiloServer, userMessage } from "../../test/fake-kilo-server";
import { longSession } from "../../test/long-session";
import { renderChat } from "../../test/render-chat";
import { REPLY_HIGHLIGHT_NAME } from "./reply-highlights";

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

const FIRST = "The redirect breaks after sign-in.";
const SECOND = "We should keep the return URL in the session.";
const ANSWER = [FIRST, SECOND].join("\n\n");
const EARLIER = "Login starts in the session middleware.";

function highlightSource(initial: ReplyHighlightTarget | null = null) {
	let target = initial;
	const listeners = new Set<() => void>();
	return {
		current: () => target,
		subscribe(listener: () => void) {
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		},
		set(next: ReplyHighlightTarget | null) {
			target = next;
			for (const listener of [...listeners]) listener();
		},
	};
}

/** A test plugin contributing a `kilo.chat/reply-highlight` source backed by `source`. */
function highlightPlugin(
	source: ReplyHighlightSource,
	seen: ReplyHighlightContext[] = [],
): { manifest: unknown; web: PluginEntry } {
	return {
		manifest: {
			manifestVersion: 1,
			id: "acme.highlights",
			displayName: "Acme highlights",
			version: "1.0.0",
			requires: { "kilo.chat/reply-highlight": "optional" },
			contributes: {
				extensions: {
					"kilo.chat/reply-highlight": [{ id: "active-passage" }],
				},
			},
		},
		web: {
			register(sdk) {
				sdk.extensions.implement(ReplyHighlight, "active-passage", (context) => {
					seen.push(context);
					return source;
				});
			},
		},
	};
}

async function showReply(
	source: ReplyHighlightSource,
	options: {
		earlierTurn?: boolean;
		seen?: ReplyHighlightContext[];
		plugins?: readonly { manifest: unknown; web: PluginEntry }[];
		strictMode?: boolean;
	} = {},
) {
	const server = new FakeKiloServer();
	const reply = (text: string) => ({ type: "text", text, time: { start: 3, end: 4 } });
	const earlier = options.earlierTurn
		? [
				userMessage("ses_a", "msg_0", "Where does login start?"),
				assistantMessage("ses_a", "msg_00", "msg_0", [reply(EARLIER)]),
			]
		: [];
	server.addChat({
		id: "ses_a",
		directory: "/projects/app",
		title: "Fix login",
		messages: [
			...earlier,
			userMessage("ses_a", "msg_1", "How do we fix login?"),
			assistantMessage("ses_a", "msg_2", "msg_1", [reply(ANSWER)]),
		],
	});
	const host = await renderChat({
		server,
		pane: agentPane({ object: chatPaneObject("ses_a") }),
		chats: [chatSummary("ses_a")],
		plugins: [highlightPlugin(source, options.seen), ...(options.plugins ?? [])],
		...(options.strictMode ? { strictMode: true } : {}),
	});
	await expect.element(page.getByText(SECOND).first()).toBeInTheDocument();
	return host;
}

const paintedRanges = () => [...(CSS.highlights.get(REPLY_HIGHLIGHT_NAME) ?? [])];
const paintedText = () => paintedRanges().map((range) => range.toString());

describe("the reply-highlight point", () => {
	it("paints the exact quoted passage of the active target, follows source updates and clears on null", async () => {
		const source = highlightSource({ messageId: "msg_2", exact: FIRST });
		const seen: ReplyHighlightContext[] = [];
		await showReply(source, { seen, strictMode: true });

		await expect.poll(paintedText).toEqual([FIRST]);
		expect(seen).toEqual([{ workSessionId: "wses_1", chatId: "ses_a" }]);

		source.set({ messageId: "msg_2", exact: SECOND, prefix: FIRST, startHint: FIRST.length });
		await expect.poll(paintedText).toEqual([SECOND]);
		expect(seen).toHaveLength(1);

		source.set(null);
		await expect.poll(() => CSS.highlights.has(REPLY_HIGHLIGHT_NAME)).toBe(false);
	});

	it("paints nothing for another message id or an unknown quote", async () => {
		const source = highlightSource({ messageId: "msg_2", exact: FIRST });
		await showReply(source, { earlierTurn: true });
		await expect.poll(paintedText).toEqual([FIRST]);

		source.set({ messageId: "msg_00", exact: FIRST });
		await expect.poll(() => CSS.highlights.has(REPLY_HIGHLIGHT_NAME)).toBe(false);

		source.set({ messageId: "msg_2", exact: FIRST });
		await expect.poll(paintedText).toEqual([FIRST]);

		source.set({ messageId: "msg_2", exact: "Text that is not in the reply." });
		await expect.poll(() => CSS.highlights.has(REPLY_HIGHLIGHT_NAME)).toBe(false);

		source.set({ messageId: "msg_2", exact: SECOND });
		await expect.poll(paintedText).toEqual([SECOND]);

		source.set({ messageId: "msg_missing", exact: SECOND });
		await expect.poll(() => CSS.highlights.has(REPLY_HIGHLIGHT_NAME)).toBe(false);
	});

	it("ignores and reports failing contributions without breaking the transcript", async () => {
		const report = vi.spyOn(console, "error").mockImplementation(() => undefined);
		const source = highlightSource({ messageId: "msg_2", exact: FIRST });
		const failing = {
			manifest: {
				manifestVersion: 1,
				id: "acme.broken",
				displayName: "Acme broken",
				version: "1.0.0",
				requires: { "kilo.chat/reply-highlight": "optional" },
				contributes: {
					extensions: {
						"kilo.chat/reply-highlight": [{ id: "broken" }],
					},
				},
			},
			web: {
				register(sdk: Parameters<PluginEntry["register"]>[0]) {
					sdk.extensions.implement(ReplyHighlight, "broken", () => {
						throw new Error("broken source");
					});
				},
			},
		};
		const returnsNothing = {
			manifest: {
				manifestVersion: 1,
				id: "acme.nothing",
				displayName: "Acme nothing",
				version: "1.0.0",
				requires: { "kilo.chat/reply-highlight": "optional" },
				contributes: {
					extensions: {
						"kilo.chat/reply-highlight": [{ id: "nothing" }],
					},
				},
			},
			web: {
				register(sdk: Parameters<PluginEntry["register"]>[0]) {
					sdk.extensions.implement(
						ReplyHighlight,
						"nothing",
						() => undefined as unknown as ReplyHighlightSource | null,
					);
				},
			},
		};
		await showReply(source, { plugins: [returnsNothing, failing], strictMode: true });

		await expect.poll(paintedText).toEqual([FIRST]);
		expect(report).toHaveBeenCalledTimes(1);
		expect(report).toHaveBeenCalledWith(
			expect.stringContaining('[kilo.chat] Reply highlight "acme.broken/broken"'),
			expect.any(Error),
		);
	});

	it("keeps an actively highlighted message mounted when the window would drop it", async () => {
		const TURNS = 60;
		const source = highlightSource({ messageId: "msg_1_a", exact: "Final answer for turn 1." });
		const server = new FakeKiloServer();
		server.addChat({
			id: "ses_a",
			directory: "/projects/app",
			title: "Long chat",
			messages: longSession("ses_a", TURNS),
		});
		await renderChat({
			server,
			pane: agentPane({ object: chatPaneObject("ses_a") }),
			chats: [chatSummary("ses_a")],
			plugins: [highlightPlugin(source)],
		});
		await expect
			.element(page.getByText(`Final answer for turn ${TURNS}.`), { timeout: 15_000 })
			.toBeInTheDocument();

		const placeholders = () => document.querySelectorAll('[data-slot="aui_message-placeholder"]');
		await vi.waitFor(() => expect(placeholders().length).toBeGreaterThan(TURNS));

		const placeholderOfTurnOne = () =>
			document.querySelector('[data-slot="aui_message-placeholder"][data-message-id="msg_1_a"]');
		expect(placeholderOfTurnOne()).toBeNull();
		const turnOneMessage = document.querySelector<HTMLElement>('[data-message-id="msg_1_a"]');
		expect(turnOneMessage).not.toBeNull();
		expect(turnOneMessage?.textContent).toContain("Final answer for turn 1.");
		await expect.poll(paintedText).toEqual(["Final answer for turn 1."]);
		const measuredHeight =
			turnOneMessage
				?.closest<HTMLElement>('[data-slot="aui_message-window"]')
				?.getBoundingClientRect().height ?? 0;
		expect(measuredHeight).toBeGreaterThan(0);

		source.set(null);
		await expect.poll(placeholderOfTurnOne).not.toBeNull();
		await expect
			.poll(() =>
				Math.abs(
					Number.parseFloat((placeholderOfTurnOne() as HTMLElement | null)?.style.height ?? "") -
						measuredHeight,
				),
			)
			.toBeLessThanOrEqual(1);
		await expect.poll(() => CSS.highlights.has(REPLY_HIGHLIGHT_NAME)).toBe(false);
	});

	it("paints the active passage in the Focus reader as well", async () => {
		const source = highlightSource({ messageId: "msg_2", exact: FIRST });
		await showReply(source);
		await expect.poll(paintedText).toEqual([FIRST]);

		await page.getByTestId("chat-message-action-read").click();
		await expect.element(page.getByTestId("shell-takeover")).toBeVisible();
		const focusContent = () => page.getByTestId("reading-mode-content").element();
		await expect
			.poll(() =>
				paintedRanges().some(
					(range) => range.toString() === FIRST && focusContent().contains(range.startContainer),
				),
			)
			.toBe(true);

		source.set({ messageId: "msg_2", exact: SECOND });
		await expect
			.poll(() =>
				paintedRanges().some(
					(range) => range.toString() === SECOND && focusContent().contains(range.startContainer),
				),
			)
			.toBe(true);
	});
});
