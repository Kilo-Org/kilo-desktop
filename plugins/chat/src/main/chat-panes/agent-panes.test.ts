import { describe, expect, it } from "vitest";

import { KernelError } from "@kilo-desktop/kernel";

import {
	AGENT_PANE_KIND,
	chatPaneObject,
	ChatPanes,
	Drafts,
	HTML_RENDER_SYSTEM_PROMPT,
} from "../../contracts";
import { workSession } from "../../test/fake-work-sessions";
import { bootChatMain } from "../test-boot";
import { leftoverChatId } from "./start-agent";

async function boot() {
	const booted = await bootChatMain({
		workSessions: { workSessions: [workSession({ id: "wses_1" })] },
	});
	const { methods } = booted.kernel.kernelSdk.domainObjects.get(ChatPanes)!;
	const panes = () => booted.workSessions!.panesOf("wses_1").panes;
	return { ...booted, methods, panes };
}

const START = { workSessionId: "wses_1", prompt: "Run the tests." };

describe("chat-panes.startAgent", () => {
	it("starts a chat with its prompt in an agent pane, with no chat asking", async () => {
		const { methods, core, panes, workSessions } = await boot();

		const started = await methods.startAgent({ ...START, title: "Tests", agent: "code" });

		expect(started).toEqual({
			chatId: "ses_created_1",
			paneId: panes()[0]!.id,
			title: "Tests",
		});
		expect(panes()[0]).toMatchObject({
			kind: AGENT_PANE_KIND,
			object: chatPaneObject("ses_created_1"),
		});
		expect(core.prompts).toMatchObject([
			{
				chatId: "ses_created_1",
				parts: [{ type: "text", text: "Run the tests." }],
				agent: "code",
				system: expect.stringContaining(HTML_RENDER_SYSTEM_PROMPT),
			},
		]);
		const [session] = workSessions!.workSessions().state.workSessions;
		expect(session?.agentStartedChats).toBeUndefined();
	});

	it("still prompts when the chat's configuration can't be read", async () => {
		const { methods, core } = await boot();
		core.failChatConfig = true;

		await methods.startAgent(START);

		expect(core.prompts).toHaveLength(1);
	});

	it("leaves nothing behind when the chat can't be created, shown or prompted", async () => {
		const { methods, core, panes, workSessions } = await boot();

		core.failCreates = true;
		await expect(methods.startAgent(START)).rejects.toThrow();
		core.failCreates = false;
		expect(core.deletes).toEqual([]);

		workSessions!.calls.open.mockImplementationOnce(() => {
			throw new KernelError("INTERNAL", "layout locked");
		});
		await expect(methods.startAgent(START)).rejects.toThrow("layout locked");
		expect(core.deletes).toEqual(["ses_created_1"]);

		core.failPrompts = true;
		const failure = await methods.startAgent(START).catch((error: unknown) => error);
		expect(failure).toMatchObject({ code: "UNAVAILABLE", message: "model unavailable" });
		expect(leftoverChatId(failure)).toBeUndefined();
		expect(core.deletes).toEqual(["ses_created_1", "ses_created_2"]);
		expect(panes()).toEqual([]);
	});

	it("names the chat it couldn't delete, keeping the first failure's message", async () => {
		const { methods, core } = await boot();
		core.failPrompts = true;
		core.failDeletes = true;

		const failure = await methods.startAgent(START).catch((error: unknown) => error);

		expect(failure).toMatchObject({ code: "UNAVAILABLE", message: "model unavailable" });
		expect(leftoverChatId(failure)).toBe("ses_created_1");
	});
});

describe("chat-panes.openAgent", () => {
	it("opens a blank agent pane holding a draft, starting nothing", async () => {
		const { methods, core, panes, chatSdk } = await boot();

		const opened = await methods.openAgent({ workSessionId: "wses_1", draft: "Review this" });

		expect(panes().map(({ id, object }) => [id, object])).toEqual([[opened.paneId, undefined]]);
		expect(chatSdk.domainObjects.get(Drafts)!.getState().drafts.wses_1?.panes).toEqual({
			[opened.paneId]: "Review this",
		});
		expect(core.prompts).toEqual([]);
	});

	it("drops the draft when the pane can't open", async () => {
		const { methods, workSessions, chatSdk } = await boot();
		workSessions!.calls.open.mockImplementationOnce(() => {
			throw new KernelError("INTERNAL", "layout locked");
		});

		await expect(
			methods.openAgent({ workSessionId: "wses_1", draft: "Review this" }),
		).rejects.toThrow("layout locked");
		expect(chatSdk.domainObjects.get(Drafts)!.getState().drafts).toEqual({});
	});
});
