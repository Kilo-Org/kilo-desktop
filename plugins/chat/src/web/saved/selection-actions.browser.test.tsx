import { HighlighterIcon, QuoteIcon, StarIcon } from "lucide-react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";

import { KernelCommand, type PluginEntry } from "@kilo-desktop/kernel";
import { useDomainObjectState } from "@kilo-desktop/kernel/web";
import { SavedItems } from "@kilo-desktop/plugin-work-sessions/contracts";
import { paintedSavedRanges } from "@kilo-desktop/ui/lib/reading/saved-highlights";

import {
	chatPaneObject,
	SelectionAction,
	type SelectionActionContext,
	type SelectionActionImplementation,
	type SelectionActionStateProps,
} from "../../contracts";
import { agentPane, chatSummary } from "../../test/chat-host";
import { assistantMessage, FakeKiloServer, userMessage } from "../../test/fake-kilo-server";
import { renderChat } from "../../test/render-chat";
import { telemetrySink } from "../../test/telemetry";

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

const ANSWER =
	"The redirect **breaks** after sign-in.\n\nWe should keep the return URL in the session.";

interface TestAction {
	readonly id: string;
	readonly title: string;
	readonly priority?: number;
	readonly command?: string;
	readonly implementation?: SelectionActionImplementation;
}

function selectionActionsPlugin(
	actions: readonly TestAction[],
	commands: Readonly<Record<string, (args?: unknown) => void>> = {},
) {
	const web: PluginEntry = {
		register(sdk) {
			for (const action of actions) {
				if (action.implementation) {
					sdk.extensions.implement(SelectionAction, action.id, action.implementation);
				}
			}
			for (const [id, run] of Object.entries(commands)) {
				sdk.extensions.implement(KernelCommand, id, run);
			}
		},
	};
	return {
		manifest: {
			manifestVersion: 1,
			id: "acme.selection",
			displayName: "Acme selection actions",
			version: "1.0.0",
			requires: {
				"kilo.chat/selection-action": "optional",
				"kilo.work-sessions/saved-items": "optional",
				"kernel/command": "optional",
			},
			contributes: {
				extensions: {
					"kilo.chat/selection-action": actions.map(({ id, title, command, priority }) => ({
						id,
						title,
						...(command ? { command } : {}),
						...(priority !== undefined ? { priority } : {}),
					})),
					...(Object.keys(commands).length > 0
						? {
								"kernel/command": Object.keys(commands).map((id) => ({ id, title: id })),
							}
						: {}),
				},
			},
		},
		web,
	};
}

async function showReply(
	plugin?: ReturnType<typeof selectionActionsPlugin>,
	options: {
		answer?: string;
		earlierTurn?: boolean;
		telemetry?: ReturnType<typeof telemetrySink>;
	} = {},
) {
	const server = new FakeKiloServer();
	const answer = options.answer ?? ANSWER;
	server.addChat({
		id: "ses_a",
		directory: "/projects/app",
		title: "Fix login",
		messages: [
			...(options.earlierTurn
				? [
						userMessage("ses_a", "msg_0", "Where does login start?"),
						assistantMessage("ses_a", "msg_00", "msg_0", [
							{ type: "text", text: "Login reads the cookie first.", time: { start: 1, end: 2 } },
						]),
					]
				: []),
			userMessage("ses_a", "msg_1", "Why does login fail?"),
			assistantMessage("ses_a", "msg_2", "msg_1", [
				{ type: "text", text: answer, time: { start: 3, end: 4 } },
			]),
		],
	});
	const host = await renderChat({
		server,
		pane: agentPane({ object: chatPaneObject("ses_a") }),
		chats: [chatSummary("ses_a", { title: "Fix login" })],
		plugins: [
			...(plugin ? [plugin] : []),
			...(options.telemetry ? [options.telemetry.plugin] : []),
		],
	});
	await expect
		.element(page.getByText("We should keep the return URL in the session.").first())
		.toBeInTheDocument();
	return host;
}

/** Selects `text` inside the first element showing it, as a person dragging over it would. */
async function selectText(text: string, within: string) {
	const element = page.getByText(within).first().element();
	const node = [...element.childNodes].find(
		(child): child is Text => child instanceof Text && child.data.includes(text),
	)!;
	const start = node.data.indexOf(text);
	const range = document.createRange();
	range.setStart(node, start);
	range.setEnd(node, start + text.length);
	const selection = getSelection()!;
	selection.removeAllRanges();
	selection.addRange(range);
	element.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
}

/** Puts a collapsed caret inside already saved text, as a click on it would. */
async function clickInSavedText(text: string, within: string) {
	const element = page.getByText(within).first().element();
	const node = [...element.childNodes].find(
		(child): child is Text => child instanceof Text && child.data.includes(text),
	)!;
	const caret = document.createRange();
	caret.setStart(node, node.data.indexOf(text) + 2);
	const selection = getSelection()!;
	selection.removeAllRanges();
	selection.addRange(caret);
	element.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
}

const menu = () => page.getByRole("toolbar", { name: "Selection" });
const qa = (id: string) => page.getByTestId(id);

describe("the selection-action point", () => {
	it("ships kilo.chat's Save, Remove and Copy as contributions", async () => {
		const host = await showReply();
		const keys = host.host.renderer.extensions.list(SelectionAction).map((entry) => entry.key);
		expect(keys).toEqual(["kilo.chat/save", "kilo.chat/remove", "kilo.chat/copy"]);

		await selectText("keep the return URL", "We should keep the return URL in the session.");
		await expect.element(menu()).toBeVisible();
		expect(qa("chat-selection-menu-save").element().textContent).toContain("Save");
		expect(qa("chat-selection-menu-copy").element().getAttribute("aria-label")).toBe("Copy");
		expect(qa("chat-selection-menu-copy").element().textContent).toBe("");
		expect(qa("chat-selection-menu-remove").query()).toBeNull();
	});

	it("passes the selected text, quote context, final-answer markdown and rendered text in chat", async () => {
		const run = vi.fn<(context: SelectionActionContext) => void>();
		await showReply(
			selectionActionsPlugin([
				{
					id: "quote",
					title: "Quote",
					priority: 950,
					implementation: {
						Button: ({ context, children }) =>
							children({
								icon: QuoteIcon,
								label: "Quote",
								run: () => {
									expect(getSelection()?.toString()).toBe("keep the return URL");
									run(context);
								},
							}),
					},
				},
			]),
		);

		await selectText("keep the return URL", "We should keep the return URL in the session.");
		const button = qa("chat-selection-menu-acme.selection.quote");
		await expect.element(button).toBeVisible();
		expect(button.element().textContent).toContain("Quote");
		expect(button.element().querySelector("svg")).not.toBeNull();
		await button.click();

		expect(run).toHaveBeenCalledOnce();
		const context = run.mock.calls[0]![0];
		expect(context).toMatchObject({
			mode: "save",
			workSessionId: expect.any(String),
			chatId: "ses_a",
			messageId: "msg_2",
			surface: "chat",
			quote: { exact: "keep the return URL" },
			markdown: ANSWER,
		});
		expect(context.mode).toBe("save");
		if (context.mode !== "save") throw new Error("expected save mode");
		expect(context.quote.prefix.length).toBeLessThanOrEqual(32);
		expect(context.quote.suffix.length).toBeLessThanOrEqual(32);
		expect(
			context.renderedText.slice(
				context.quote.startHint,
				context.quote.startHint + context.quote.exact.length,
			),
		).toBe("keep the return URL");
		await expect.element(menu()).not.toBeInTheDocument();
	});

	it("passes the final answer after the last tool call as markdown", async () => {
		const run = vi.fn<(context: SelectionActionContext) => void>();
		const server = new FakeKiloServer();
		server.addChat({
			id: "ses_a",
			directory: "/projects/app",
			title: "Fix login",
			messages: [
				userMessage("ses_a", "msg_1", "Why does login fail?"),
				assistantMessage("ses_a", "msg_2", "msg_1", [
					{ type: "step-start" },
					{ type: "text", text: "Let me check the settings file.", time: { start: 1, end: 2 } },
					{
						type: "tool",
						tool: "read",
						callID: "call_read",
						state: {
							status: "completed",
							input: { filePath: "/projects/app/settings.ts" },
							output: "export const speed = 1;",
							title: "settings.ts",
							metadata: {},
							time: { start: 2, end: 3 },
						},
					},
					{ type: "reasoning", text: "Looks fine", time: { start: 3, end: 4 } },
					{ type: "text", text: "The redirect **breaks**.", time: { start: 4, end: 5 } },
					{ type: "text", text: "Keep the return URL.", time: { start: 5, end: 6 } },
					{
						type: "step-finish",
						reason: "stop",
						cost: 0,
						tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
					},
				]),
			],
		});
		await renderChat({
			server,
			pane: agentPane({ object: chatPaneObject("ses_a") }),
			chats: [chatSummary("ses_a", { title: "Fix login" })],
			plugins: [
				selectionActionsPlugin([
					{ id: "quote", title: "Quote", priority: 950, implementation: { run } },
				]),
			],
		});
		await expect.element(page.getByText("Keep the return URL.").first()).toBeVisible();

		await selectText("Keep the return URL", "Keep the return URL.");
		const quote = qa("chat-selection-menu-acme.selection.quote");
		await expect.element(quote).toBeVisible();
		await quote.click();

		expect(run).toHaveBeenCalledOnce();
		const context = run.mock.calls[0]![0];
		expect(context).toMatchObject({
			mode: "save",
			markdown: "The redirect **breaks**.\n\nKeep the return URL.",
			quote: { exact: "Keep the return URL" },
		});
		if (context.mode !== "save") throw new Error("expected save mode");
		expect(context.markdown).not.toContain("Let me check");
		expect(context.renderedText).toContain("Keep the return URL.");
	});

	it("passes the saved item in remove mode and lets third-party actions sit alongside the built-ins", async () => {
		const run = vi.fn<(context: SelectionActionContext) => void>();
		const host = await showReply(
			selectionActionsPlugin([
				{ id: "quote", title: "Quote", priority: 950, implementation: { run } },
			]),
		);

		await selectText("keep the return URL", "We should keep the return URL in the session.");
		await qa("chat-selection-menu-save").click();
		await expect.poll(() => host.workSessions.saved().state.items).toHaveLength(1);
		const [item] = host.workSessions.saved().state.items;

		await expect.element(qa("chat-selection-menu-remove")).toBeVisible();
		const ids = [...menu().element().querySelectorAll("button[data-qa-id]")].map((button) =>
			button.getAttribute("data-qa-id"),
		);
		expect(ids).toEqual([
			"chat-selection-menu-remove",
			"chat-selection-menu-acme.selection.quote",
			"chat-selection-menu-copy",
		]);
		expect(menu().element().querySelector("[data-selection-menu-divider]")).not.toBeNull();

		await qa("chat-selection-menu-acme.selection.quote").click();
		expect(run).toHaveBeenCalledWith({
			mode: "remove",
			workSessionId: expect.any(String),
			chatId: "ses_a",
			messageId: "msg_2",
			surface: "chat",
			item,
		});
	});

	it("runs a contribution's command with the selection context when it has no implementation", async () => {
		const command = vi.fn();
		await showReply(
			selectionActionsPlugin(
				[{ id: "flag", title: "Flag selection", command: "acme.selection/flag" }],
				{
					flag: command,
				},
			),
		);

		await selectText("keep the return URL", "We should keep the return URL in the session.");
		const flag = qa("chat-selection-menu-acme.selection.flag");
		await expect.element(flag).toBeVisible();
		expect(flag.element().textContent).toBe("Flag selection");
		await flag.click();

		await vi.waitFor(() =>
			expect(command).toHaveBeenCalledWith(
				expect.objectContaining({
					mode: "save",
					messageId: "msg_2",
					quote: expect.objectContaining({ exact: "keep the return URL" }),
				}),
			),
		);
	});

	it("orders actions by priority, highest first, around the built-ins", async () => {
		await showReply(
			selectionActionsPlugin([
				{ id: "low", title: "Low", priority: 100, implementation: { run: () => {} } },
				{ id: "high", title: "High", priority: 2000, implementation: { run: () => {} } },
			]),
		);

		await selectText("keep the return URL", "We should keep the return URL in the session.");
		await expect.element(menu()).toBeVisible();
		const ids = [...menu().element().querySelectorAll("button[data-qa-id]")].map((button) =>
			button.getAttribute("data-qa-id"),
		);
		expect(ids).toEqual([
			"chat-selection-menu-acme.selection.high",
			"chat-selection-menu-save",
			"chat-selection-menu-copy",
			"chat-selection-menu-acme.selection.low",
		]);
	});

	it("supports hidden, mode-specific and disabled actions", async () => {
		const disabledRun = vi.fn();
		await showReply(
			selectionActionsPlugin([
				{
					id: "hidden",
					title: "Hidden action",
					implementation: {
						Button: ({ children }) => children({ hidden: true, label: "Hidden action" }),
					},
				},
				{
					id: "disabled",
					title: "Disabled action",
					implementation: {
						Button: ({ children }) =>
							children({ label: "Disabled action", disabled: true, run: disabledRun }),
					},
				},
				{
					id: "remove-only",
					title: "Remove only",
					priority: 980,
					implementation: {
						Button: ({ context, children }) =>
							children({ label: "Remove only", hidden: context.mode !== "remove" }),
					},
				},
			]),
		);

		await selectText("keep the return URL", "We should keep the return URL in the session.");
		await expect.element(menu()).toBeVisible();
		expect(page.getByRole("button", { name: "Hidden action" }).query()).toBeNull();
		expect(page.getByRole("button", { name: "Remove only" }).query()).toBeNull();
		const disabled = page.getByRole("button", { name: "Disabled action" });
		await expect.element(disabled).toBeDisabled();
		await disabled.click({ force: true }).catch(() => undefined);
		expect(disabledRun).not.toHaveBeenCalled();

		await qa("chat-selection-menu-save").click();
		await expect.element(qa("chat-selection-menu-remove")).toBeVisible();
		await expect.element(page.getByRole("button", { name: "Remove only" })).toBeVisible();
	});

	it("supports icon-only actions and draws aria labels, keeping actions keyboard-focusable and dismissible", async () => {
		const run = vi.fn();
		await showReply(
			selectionActionsPlugin([
				{
					id: "mark",
					title: "Mark result",
					priority: 950,
					implementation: {
						Button: ({ children }) =>
							children({
								icon: HighlighterIcon,
								iconOnly: true,
								ariaLabel: "Mark selection",
								run,
							}),
					},
				},
			]),
		);

		await selectText("keep the return URL", "We should keep the return URL in the session.");
		const button = page.getByRole("button", { name: "Mark selection" });
		await expect.element(button).toBeVisible();
		expect(button.element().textContent).toBe("");
		expect(button.element().querySelector("svg")).not.toBeNull();

		button.element().focus();
		expect(document.activeElement).toBe(button.element());
		await userEvent.keyboard("{Enter}");
		expect(run).toHaveBeenCalledOnce();
		await expect.element(menu()).not.toBeInTheDocument();

		await selectText("return URL", "We should keep the return URL in the session.");
		await expect.element(menu()).toBeVisible();
		await userEvent.keyboard("{Escape}");
		await expect.element(menu()).not.toBeInTheDocument();

		await selectText("return URL", "We should keep the return URL in the session.");
		await expect.element(menu()).toBeVisible();
		document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
		await expect.element(menu()).not.toBeInTheDocument();
	});

	it("renders a stateful contribution through RenderContribution so contribution-scoped domain hooks work", async () => {
		function CountedButton({ children }: SelectionActionStateProps) {
			const count = useDomainObjectState(SavedItems, (state) => state.items.length) ?? 0;
			return children({
				icon: StarIcon,
				label: `Quote (${count})`,
				run: () => {},
			});
		}
		await showReply(
			selectionActionsPlugin([
				{ id: "counted", title: "Quote", priority: 950, implementation: { Button: CountedButton } },
			]),
		);

		await selectText("keep the return URL", "We should keep the return URL in the session.");
		await expect.element(page.getByRole("button", { name: "Quote (0)" })).toBeVisible();
		await qa("chat-selection-menu-save").click();
		await expect.element(page.getByRole("button", { name: "Quote (1)" })).toBeVisible();
	});

	it("catches and logs a failing action without breaking the menu or chat", async () => {
		const host = await showReply(
			selectionActionsPlugin([
				{
					id: "broken",
					title: "Broken action",
					implementation: {
						run: async () => {
							throw new Error("boom");
						},
					},
				},
			]),
		);
		const log = vi.spyOn(host.host.renderer.kernelSdk.logger, "error");

		await selectText("keep the return URL", "We should keep the return URL in the session.");
		await qa("chat-selection-menu-acme.selection.broken").click();

		await vi.waitFor(() =>
			expect(log).toHaveBeenCalledWith(
				'Selection action "acme.selection/broken" failed',
				expect.any(Error),
			),
		);
		await expect.element(menu()).not.toBeInTheDocument();
		await expect
			.element(page.getByText("We should keep the return URL in the session.").first())
			.toBeVisible();

		await selectText("return URL", "We should keep the return URL in the session.");
		await expect.element(qa("chat-selection-menu-save")).toBeVisible();
	});

	it("runs the built-in Save, Remove and Copy through the point with telemetry and selection clearing", async () => {
		const writeText = vi.fn<(text: string) => Promise<void>>(() => Promise.resolve());
		vi.spyOn(navigator.clipboard, "writeText").mockImplementation(writeText);
		const telemetry = telemetrySink();
		const host = await showReply(undefined, { telemetry });

		await selectText("keep the return URL", "We should keep the return URL in the session.");
		await qa("chat-selection-menu-copy").click();
		await expect.poll(() => writeText).toHaveBeenCalledWith("keep the return URL");
		expect(getSelection()?.toString() ?? "").toBe("");
		await expect.element(menu()).not.toBeInTheDocument();

		await selectText("keep the return URL", "We should keep the return URL in the session.");
		await qa("chat-selection-menu-save").click();
		await expect.poll(() => host.workSessions.saved().state.items).toHaveLength(1);
		await expect
			.poll(() => paintedSavedRanges().map((range) => range.toString()))
			.toEqual(["keep the return URL"]);
		await expect.element(page.getByTestId("chat-saved-toast")).toBeVisible();

		await qa("chat-selection-menu-copy").click();
		await expect.poll(() => writeText).toHaveBeenCalledTimes(2);
		await expect.element(menu()).not.toBeInTheDocument();

		await clickInSavedText("return URL", "We should keep the return URL in the session.");
		await expect.element(qa("chat-selection-menu-remove")).toBeVisible();
		await qa("chat-selection-menu-remove").click();
		await expect.poll(() => host.workSessions.saved().state.items).toEqual([]);
		await expect.element(page.getByRole("status").getByText("Removed from Saved")).toBeVisible();
		expect(telemetry.events("selection-menu-used")).toEqual([
			{ action: "copy", surface: "chat" },
			{ action: "save", surface: "chat" },
			{ action: "copy", surface: "chat" },
			{ action: "remove", surface: "chat" },
		]);
		expect(telemetry.events("saved-item-added")).toHaveLength(1);
		expect(telemetry.events("saved-item-removed")).toHaveLength(1);
	});

	it("passes the Focus surface and runs contributed actions there too", async () => {
		const run = vi.fn<(context: SelectionActionContext) => void>();
		await showReply(
			selectionActionsPlugin([
				{ id: "quote", title: "Quote", priority: 950, implementation: { run } },
			]),
		);

		await page.getByTestId("chat-message-action-read").click();
		await expect.element(page.getByTestId("shell-takeover")).toBeVisible();
		const focus = page.getByTestId("reading-mode-content");
		const paragraph = focus
			.getByText("We should keep the return URL in the session.")
			.first()
			.element();
		const node = [...paragraph.childNodes].find(
			(child): child is Text => child instanceof Text && child.data.includes("keep the return URL"),
		)!;
		const range = document.createRange();
		range.setStart(node, node.data.indexOf("keep the return URL"));
		range.setEnd(node, node.data.indexOf("keep the return URL") + "keep the return URL".length);
		const selection = getSelection()!;
		selection.removeAllRanges();
		selection.addRange(range);
		paragraph.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));

		await expect.element(menu()).toBeVisible();
		await expect.element(qa("chat-selection-menu-save")).toBeVisible();
		await qa("chat-selection-menu-acme.selection.quote").click();

		expect(run).toHaveBeenCalledWith(
			expect.objectContaining({
				mode: "save",
				surface: "focus",
				messageId: "msg_2",
				quote: expect.objectContaining({ exact: "keep the return URL" }),
			}),
		);
		await expect.element(menu()).not.toBeInTheDocument();
	});

	it("leaves an async action's context snapshot unchanged after selection changes and dismissal", async () => {
		let release!: () => void;
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		let afterAwait: SelectionActionContext | undefined;
		await showReply(
			selectionActionsPlugin([
				{
					id: "slow",
					title: "Slow",
					implementation: {
						run: async (context) => {
							await gate;
							afterAwait = context;
						},
					},
				},
			]),
		);

		await selectText("keep the return URL", "We should keep the return URL in the session.");
		await qa("chat-selection-menu-acme.selection.slow").click();
		await expect.element(menu()).not.toBeInTheDocument();
		await selectText("after sign-in", "The redirect breaks after sign-in.");
		await expect.element(menu()).toBeVisible();
		await userEvent.keyboard("{Escape}");
		await expect.element(menu()).not.toBeInTheDocument();
		release();

		await vi.waitFor(() => expect(afterAwait).toBeDefined());
		expect(afterAwait).toMatchObject({
			mode: "save",
			messageId: "msg_2",
			quote: { exact: "keep the return URL" },
		});
	});
});
