import { describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";

import {
	OPEN_WORK_SESSION_TOOL_NAME,
	WorkSessions,
	type OpenWorkSessionResult,
} from "@kilo-desktop/plugin-work-sessions/contracts";

import { chatPaneObject, START_AGENT_TOOL_NAME } from "../../contracts";
import { agentPane, chatSummary, workSession, type ChatHostOptions } from "../../test/chat-host";
import { assistantMessage, FakeKiloServer, userMessage } from "../../test/fake-kilo-server";
import { renderChat } from "../../test/render-chat";
import { expandAll, toolPart } from "../../test/transcript";

type ToolPart = ReturnType<typeof toolPart>;

async function renderCalls(
	parts: readonly ToolPart[],
	options: Pick<ChatHostOptions, "windows"> = {},
) {
	const server = new FakeKiloServer();
	server.addChat({
		id: "ses_a",
		directory: "/projects/app",
		title: "Chat",
		messages: [
			userMessage("ses_a", "msg_1", "Open a session"),
			assistantMessage("ses_a", "msg_2", "msg_1", [...parts]),
		],
	});
	const host = await renderChat({
		server,
		pane: agentPane({ object: chatPaneObject("ses_a") }),
		chats: [chatSummary("ses_a")],
		otherWorkSessions: [workSession({ id: "wses_new", title: "Dev site" })],
		...options,
	});
	await expect.element(page.getByText("Open a session")).toBeInTheDocument();
	return host;
}

const opened = (patch: Partial<OpenWorkSessionResult> = {}): string =>
	JSON.stringify({
		workSessionId: "wses_new",
		title: "Dev site",
		isolation: "new-worktree",
		directory: "/projects/app/.kilo/worktrees/new",
		branch: "kilo/new",
		panes: [],
		shown: false,
		...patch,
	} satisfies OpenWorkSessionResult);

describe("open_work_session UI", () => {
	it("shows where the session runs, what it opens and that it switches there before asking", async () => {
		const host = await renderCalls([
			toolPart(
				OPEN_WORK_SESSION_TOOL_NAME,
				{
					status: "running",
					input: {
						title: "Dev site",
						isolation: "new-worktree",
						baseBranch: "develop",
						panes: [
							{ kind: "kilo.chat/agent" },
							{ url: "http://localhost:3000" },
							{ file: "README.md" },
						],
						show: true,
					},
				},
				"call_open",
			),
		]);
		await vi.waitFor(() => expect(host.server.openStreams).toBe(1));

		host.server.askPermission("ses_a", {
			id: "per_open",
			permission: OPEN_WORK_SESSION_TOOL_NAME,
			patterns: ["*"],
			always: ["*"],
			tool: { messageID: "msg_2", callID: "call_open" },
		});

		await expect.element(page.getByText("Allow open session “Dev site”?")).toBeVisible();
		const detail = page.getByTestId("open-work-session-permission-detail");
		await expect.element(detail.getByText("New worktree from develop")).toBeVisible();
		await expect.element(detail.getByText("Agent", { exact: true })).toBeVisible();
		await expect.element(detail.getByText("http://localhost:3000")).toBeVisible();
		await expect.element(detail.getByText("README.md")).toBeVisible();
		await expect.element(detail.getByText("Switch to the new session")).toBeVisible();
		await expect.element(page.getByTestId("kilo-permission-always")).not.toBeInTheDocument();
	});

	it("says a worktree is made in a Git repository when the agent didn't choose", async () => {
		const host = await renderCalls([
			toolPart(OPEN_WORK_SESSION_TOOL_NAME, { status: "running", input: {} }, "call_open"),
		]);
		await vi.waitFor(() => expect(host.server.openStreams).toBe(1));

		host.server.askPermission("ses_a", {
			id: "per_open",
			permission: OPEN_WORK_SESSION_TOOL_NAME,
			patterns: ["*"],
			tool: { messageID: "msg_2", callID: "call_open" },
		});

		const detail = page.getByTestId("open-work-session-permission-detail");
		await expect.element(detail.getByText(/New worktree from the default branch/)).toBeVisible();
		await expect.element(detail.getByText("None (empty session)")).toBeVisible();
	});

	it("opens the session from its row, only while it exists", async () => {
		const host = await renderCalls([
			toolPart(OPEN_WORK_SESSION_TOOL_NAME, { input: {}, output: opened() }, "call_1"),
			toolPart(
				OPEN_WORK_SESSION_TOOL_NAME,
				{ input: {}, output: opened({ workSessionId: "wses_gone", title: "Deleted" }) },
				"call_2",
			),
			toolPart(
				OPEN_WORK_SESSION_TOOL_NAME,
				{ status: "error", input: { title: "Refused" }, error: "Permission denied" },
				"call_3",
			),
		]);
		await expandAll();

		const rows = page.getByTestId("open-work-session-tool-row");
		await expect.element(rows).toHaveLength(3);
		await expect.poll(() => rows.nth(0).element().textContent).toContain("Opened session");
		await expect.poll(() => rows.nth(2).element().textContent).toContain("Failed to open session");

		const open = page.getByTestId("open-work-session-show");
		await expect.element(open).toHaveLength(1);
		await open.click();
		await vi.waitFor(() => expect(host.navigatorOpened).toHaveBeenCalledWith("wses_new"));
	});

	it("names the session an agent starts in, and goes there from the agent's row", async () => {
		const host = await renderCalls([
			toolPart(
				START_AGENT_TOOL_NAME,
				{
					input: { prompt: "Fix it", workSessionId: "wses_new" },
					output: JSON.stringify({
						workSessionId: "wses_new",
						paneId: "pane_peer",
						chatId: "ses_peer",
						title: "Fixer",
					}),
				},
				"call_done",
			),
			toolPart(
				START_AGENT_TOOL_NAME,
				{ status: "running", input: { prompt: "Fix it", workSessionId: "wses_new" } },
				"call_start",
			),
		]);
		host.workSessions.panes().setState({
			byWorkSession: {
				...host.workSessions.panes().state.byWorkSession,
				wses_new: {
					panes: [agentPane({ id: "pane_peer" })],
					activePaneId: null,
					layout: null,
					arrangement: "tiles",
				},
			},
		});
		await vi.waitFor(() => expect(host.server.openStreams).toBe(1));
		host.server.askPermission("ses_a", {
			id: "per_start",
			permission: START_AGENT_TOOL_NAME,
			patterns: ["*"],
			tool: { messageID: "msg_2", callID: "call_start" },
		});

		const detail = page.getByTestId("start-agent-permission-detail");
		await expect.element(detail.getByText("Dev site")).toBeVisible();

		await expandAll();
		await page.getByTestId("peer-agent-focus").click();
		await vi.waitFor(() => expect(host.navigatorOpened).toHaveBeenCalledWith("wses_new"));
		expect(host.panesOf("wses_new")?.activePaneId).toBe("pane_peer");
	});

	it("shows the session in the main window from a pop-out's rows", async () => {
		const windows = {
			open: vi.fn(async () => "w9"),
			focus: vi.fn(),
			close: vi.fn(),
			setHidden: vi.fn(),
			focusMain: vi.fn(),
		};
		const host = await renderCalls(
			[
				toolPart(OPEN_WORK_SESSION_TOOL_NAME, { input: {}, output: opened() }, "call_open"),
				toolPart(
					START_AGENT_TOOL_NAME,
					{
						input: { prompt: "Fix it", workSessionId: "wses_new" },
						output: JSON.stringify({
							workSessionId: "wses_new",
							paneId: "pane_peer",
							chatId: "ses_peer",
							title: "Fixer",
						}),
					},
					"call_start",
				),
			],
			{ windows },
		);
		host.workSessions.panes().setState({
			byWorkSession: {
				...host.workSessions.panes().state.byWorkSession,
				wses_new: {
					panes: [agentPane({ id: "pane_peer" })],
					activePaneId: null,
					layout: null,
					arrangement: "tiles",
				},
			},
		});
		const requested: string[] = [];
		host.host.main.kernelSdk.domainObjects
			.get(WorkSessions)!
			.on("open-requested", ({ workSessionId }) => requested.push(workSessionId));
		await host.popOut();
		await expect.element(page.getByText("Open a session")).toBeInTheDocument();
		await expandAll();

		await page.getByTestId("open-work-session-show").click();
		await vi.waitFor(() => expect(windows.focusMain).toHaveBeenCalledTimes(1));
		expect(requested).toEqual(["wses_new"]);

		await page.getByTestId("peer-agent-focus").click();
		await vi.waitFor(() => expect(windows.focusMain).toHaveBeenCalledTimes(2));
		expect(requested).toEqual(["wses_new", "wses_new"]);
		expect(host.panesOf("wses_new")?.activePaneId).toBe("pane_peer");
	});
});
