import { BookmarkIcon, Volume2Icon } from "lucide-react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";

import { KernelCommand, type PluginEntry } from "@kilo-desktop/kernel";

import {
	chatPaneObject,
	MessageAction,
	type MessageActionContext,
	type MessageActionImplementation,
	type MessageActionStateProps,
} from "../../contracts";
import { agentPane, chatSummary } from "../../test/chat-host";
import { assistantMessage, FakeKiloServer, userMessage } from "../../test/fake-kilo-server";
import { renderChat } from "../../test/render-chat";

afterEach(() => {
	vi.unstubAllGlobals();
});

interface TestAction {
	readonly id: string;
	readonly title: string;
	readonly slot?: "bar" | "more";
	readonly command?: string;
	readonly priority?: number;
	readonly implementation?: MessageActionImplementation;
}

function actionsPlugin(
	actions: readonly TestAction[],
	commands: Readonly<Record<string, (args?: unknown) => void>> = {},
) {
	const web: PluginEntry = {
		register(sdk) {
			for (const action of actions) {
				if (action.implementation) {
					sdk.extensions.implement(MessageAction, action.id, action.implementation);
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
			id: "acme.actions",
			displayName: "Acme actions",
			version: "1.0.0",
			requires: { "kilo.chat/message-action": "optional", "kernel/command": "optional" },
			contributes: {
				extensions: {
					"kilo.chat/message-action": actions.map(({ id, title, slot, command, priority }) => ({
						id,
						title,
						...(slot ? { slot } : {}),
						...(command ? { command } : {}),
						...(priority !== undefined ? { priority } : {}),
					})),
					"kernel/command": Object.keys(commands).map((id) => ({ id, title: id })),
				},
			},
		},
		web,
	};
}

const reply = (id: string, parentId: string, text: string) =>
	assistantMessage("ses_a", id, parentId, [
		{ type: "reasoning", text: "Private thoughts", time: { start: 1, end: 2 } },
		{ type: "text", text, time: { start: 2, end: 3 } },
	]);

async function showChat(
	plugin: ReturnType<typeof actionsPlugin>,
	turns = 1,
	/** Builds the first reply; called after its prompt, so it is timed after it. */
	firstReply = () => reply("msg_2", "msg_1", "First **answer**"),
	shownText = "answer",
) {
	const server = new FakeKiloServer();
	const messages = [userMessage("ses_a", "msg_1", "First prompt"), firstReply()];
	if (turns > 1) {
		messages.push(
			userMessage("ses_a", "msg_3", "Second prompt"),
			reply("msg_4", "msg_3", "Second answer"),
		);
	}
	server.addChat({ id: "ses_a", directory: "/projects/app", title: "Chat", messages });
	const host = await renderChat({
		server,
		pane: agentPane({ object: chatPaneObject("ses_a") }),
		chats: [chatSummary("ses_a")],
		plugins: [plugin],
	});
	await expect.element(page.getByText(turns > 1 ? "Second answer" : shownText)).toBeVisible();
	return host;
}

const actionBar = (messageId: string) =>
	document.querySelector<HTMLElement>(
		`[data-message-id="${messageId}"] .aui-assistant-action-bar-root`,
	);

describe("the message-action point", () => {
	it("draws a contributed action in the reply's action bar and runs it with the reply", async () => {
		const run = vi.fn<(context: MessageActionContext) => void>();
		await showChat(actionsPlugin([{ id: "save", title: "Save reply", implementation: { run } }]));

		await page.getByRole("button", { name: "Save reply" }).click();

		expect(run).toHaveBeenCalledWith({
			workSessionId: expect.any(String),
			chatId: "ses_a",
			messageId: "msg_2",
			text: "First **answer**",
		});
	});

	it("runs a contribution's command with the reply when it has no implementation", async () => {
		const command = vi.fn();
		await showChat(
			actionsPlugin([{ id: "save", title: "Save reply", command: "acme.actions/save" }], {
				save: command,
			}),
		);

		await page.getByRole("button", { name: "Save reply" }).click();

		await vi.waitFor(() =>
			expect(command).toHaveBeenCalledWith(expect.objectContaining({ messageId: "msg_2" })),
		);
		const save = page.getByRole("button", { name: "Save reply" }).element();
		expect(save.textContent).toBe("Save reply");
		expect(save.querySelector(".aui-sr-only")).toBeNull();
	});

	it("draws the action from its Button's state, and leaves out a hidden one", async () => {
		function Toggle({ children }: MessageActionStateProps) {
			const [on, setOn] = useState(false);
			return children({
				icon: Volume2Icon,
				ariaLabel: on ? "Stop reading" : "Read aloud",
				pressed: on,
				run: () => setOn(!on),
			});
		}
		await showChat(
			actionsPlugin([
				{ id: "read-aloud", title: "Read", implementation: { Button: Toggle } },
				{
					id: "gone",
					title: "Gone",
					implementation: { Button: ({ children }) => children({ hidden: true }) },
				},
			]),
		);

		await page.getByRole("button", { name: "Read aloud" }).click();

		await expect
			.element(page.getByRole("button", { name: "Stop reading" }))
			.toHaveAttribute("aria-pressed", "true");
		expect(page.getByRole("button", { name: "Gone" }).query()).toBeNull();
	});

	it("puts a `more` action in the More menu", async () => {
		const run = vi.fn();
		await showChat(
			actionsPlugin([
				{
					id: "reply-bookmark",
					title: "Bookmark reply",
					slot: "more",
					implementation: {
						run,
						Button: ({ children }) => children({ icon: BookmarkIcon, label: "Bookmark" }),
					},
				},
			]),
		);
		expect(page.getByRole("button", { name: "Bookmark reply" }).query()).toBeNull();

		await page.getByRole("button", { name: "More" }).click();
		await page.getByRole("menuitem", { name: "Bookmark" }).click();

		expect(run).toHaveBeenCalledWith(expect.objectContaining({ messageId: "msg_2" }));
	});

	it("keeps an earlier reply's action bar showing while an action pins it", async () => {
		function Pin({ children }: MessageActionStateProps) {
			const [pinned, setPinned] = useState(false);
			return children({
				ariaLabel: pinned ? "Unpin" : "Pin",
				pinned,
				run: () => setPinned(!pinned),
			});
		}
		await showChat(
			actionsPlugin([{ id: "pin", title: "Pin", implementation: { Button: Pin } }]),
			2,
		);
		await vi.waitFor(() => expect(actionBar("msg_2")?.dataset.shown).toBe("false"));
		expect(actionBar("msg_4")?.dataset.shown).toBe("true");

		const pin = document.querySelector<HTMLButtonElement>(
			'[data-message-id="msg_2"] [aria-label="Pin"]',
		)!;
		pin.focus();
		await userEvent.keyboard("{Enter}");
		pin.blur();
		await userEvent.unhover(page.getByText("First prompt"));

		await vi.waitFor(() => expect(actionBar("msg_2")?.dataset.shown).toBe("true"));
	});
	it("gives the reply's final answer, not what it said between tool calls or its step markers", async () => {
		const run = vi.fn<(context: MessageActionContext) => void>();
		const worked = () =>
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
				{ type: "text", text: "The speed is **1**.", time: { start: 4, end: 5 } },
				{ type: "text", text: "Nothing else to change.", time: { start: 5, end: 6 } },
				{
					type: "step-finish",
					reason: "stop",
					cost: 0,
					tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
				},
			]);
		await showChat(
			actionsPlugin([{ id: "save", title: "Save reply", implementation: { run } }]),
			1,
			worked,
			"Nothing else to change.",
		);

		await page.getByRole("button", { name: "Save reply" }).click();

		expect(run).toHaveBeenCalledWith(
			expect.objectContaining({ text: "The speed is **1**.\n\nNothing else to change." }),
		);
	});

	it("ships kilo.chat's Copy, Bookmark, Read and Export through the point, ahead of other plugins' actions", async () => {
		await showChat(
			actionsPlugin([
				{ id: "save", title: "Save reply", priority: 500, implementation: { run: () => {} } },
				{
					id: "reply-bookmark",
					title: "Bookmark reply",
					slot: "more",
					priority: 500,
					implementation: { run: () => {} },
				},
			]),
		);
		const bar = actionBar("msg_2")!;

		const barActions = [...bar.querySelectorAll("[data-qa-id^='chat-message-action-']")].map(
			(element) => element.getAttribute("data-qa-id"),
		);
		expect(barActions).toEqual([
			"chat-message-action-copy",
			"chat-message-action-bookmark",
			"chat-message-action-read",
			"chat-message-action-save",
		]);

		await page.getByRole("button", { name: "More" }).click();
		await expect.element(page.getByRole("menuitem", { name: "Export as Markdown" })).toBeVisible();
		const items = page
			.getByRole("menuitem")
			.elements()
			.map((element) => element.textContent);
		expect(items).toEqual(["Export as Markdown", "Bookmark reply"]);
	});
});
