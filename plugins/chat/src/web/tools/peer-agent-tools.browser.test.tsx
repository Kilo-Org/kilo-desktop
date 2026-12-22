import { describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";

import { Tool, type ToolCallContext } from "@kilo-desktop/plugin-core/contracts";
import { Panes } from "@kilo-desktop/plugin-work-sessions/contracts";

import {
	chatPaneObject,
	OPEN_AGENT_TOOL_ID,
	OPEN_AGENT_TOOL_NAME,
	START_AGENT_TOOL_NAME,
} from "../../contracts";
import { agentPane, chatSummary } from "../../test/chat-host";
import { assistantMessage, FakeKiloServer, userMessage } from "../../test/fake-kilo-server";
import { renderChat } from "../../test/render-chat";
import { expandAll, toolPart } from "../../test/transcript";

const reply = (text: string) => ({ type: "text", text, time: { start: 3, end: 4 } });

describe("peer agent tools UI", () => {
	it("shows title, placement, mode, resolved informal model, effort, focus disclosure and initial prompt on a start_agent permission card without Always allow", async () => {
		const server = new FakeKiloServer();
		server.addChat({
			id: "ses_a",
			directory: "/projects/app",
			title: "Chat",
			messages: [
				userMessage("ses_a", "msg_1", "Spin up a parallel agent"),
				assistantMessage("ses_a", "msg_2", "msg_1", [
					toolPart(
						START_AGENT_TOOL_NAME,
						{
							status: "running",
							input: {
								title: "Test runner",
								agent: "architect",
								model: "sonnet",
								variant: "high",
								placement: "group",
								activate: true,
								prompt: "Audit the test suite and list slow specs.",
							},
						},
						"call_start_1",
					),
				]),
			],
		});
		const host = await renderChat({
			server,
			pane: agentPane({ object: chatPaneObject("ses_a") }),
			chats: [chatSummary("ses_a")],
			models: {
				ready: true,
				aiProviders: {
					anthropic: {
						id: "anthropic",
						name: "Anthropic",
						connected: true,
						env: [],
						canDisconnect: true,
					},
				},
				models: {
					"anthropic/claude-sonnet": {
						aiProviderId: "anthropic",
						modelId: "claude-sonnet",
						name: "Claude Sonnet",
						variants: ["low", "high"],
						attachments: true,
						reasoning: true,
						free: false,
						byok: false,
					},
				},
			},
		});
		await expect.element(page.getByText("Spin up a parallel agent")).toBeInTheDocument();
		await vi.waitFor(() => expect(host.server.openStreams).toBe(1));

		host.server.askPermission("ses_a", {
			id: "per_start_1",
			permission: START_AGENT_TOOL_NAME,
			patterns: ["*"],
			always: ["*"],
			tool: { messageID: "msg_2", callID: "call_start_1" },
		});

		await expect.element(page.getByTestId("kilo-permission-card")).toBeVisible();
		await expect.element(page.getByText("Allow start agent tab “Test runner”?")).toBeVisible();
		await expect.element(page.getByTestId("start-agent-permission-detail")).toBeVisible();
		await expect.element(page.getByText("New tab group")).toBeVisible();
		await expect.element(page.getByText("architect")).toBeVisible();
		await expect.element(page.getByText("Claude Sonnet (anthropic/claude-sonnet)")).toBeVisible();
		await expect.element(page.getByText("high")).toBeVisible();
		await expect.element(page.getByText("Switch to new tab")).toBeVisible();
		await expect.element(page.getByText("Audit the test suite and list slow specs.")).toBeVisible();
		await expect.element(page.getByTestId("kilo-permission-always")).not.toBeInTheDocument();

		await page.getByTestId("kilo-permission-once").click();
		await expect
			.poll(() => host.server.requestsTo("POST", "/permission/per_start_1/reply")[0]?.body)
			.toMatchObject({ reply: "once" });
		expect(host.agent.calls.replyPermission).toHaveBeenCalledWith({
			chatId: "ses_a",
			permissionId: "per_start_1",
			reply: "once",
			interactive: true,
		});
	});

	it("still shows the prompt on a start_agent permission card when an optional arg is malformed", async () => {
		const server = new FakeKiloServer();
		server.addChat({
			id: "ses_a",
			directory: "/projects/app",
			title: "Chat",
			messages: [
				userMessage("ses_a", "msg_1", "Run check"),
				assistantMessage("ses_a", "msg_2", "msg_1", [
					toolPart(
						START_AGENT_TOOL_NAME,
						{
							status: "running",
							input: {
								placement: "unsupported-placement",
								prompt: "Inspect the error logs.",
							},
						},
						"call_start_bad",
					),
				]),
			],
		});
		const host = await renderChat({
			server,
			pane: agentPane({ object: chatPaneObject("ses_a") }),
			chats: [chatSummary("ses_a")],
		});
		await expect.element(page.getByText("Run check")).toBeInTheDocument();
		await vi.waitFor(() => expect(host.server.openStreams).toBe(1));

		host.server.askPermission("ses_a", {
			id: "per_start_bad",
			permission: START_AGENT_TOOL_NAME,
			patterns: ["*"],
			always: ["*"],
			tool: { messageID: "msg_2", callID: "call_start_bad" },
		});

		await expect.element(page.getByTestId("start-agent-permission-detail")).toBeVisible();
		await expect.element(page.getByText("Inspect the error logs.")).toBeVisible();
	});

	it("renders peer agent tool rows, distinguishes failed calls, and focuses the opened pane when clicked", async () => {
		const server = new FakeKiloServer();
		server.addChat({
			id: "ses_a",
			directory: "/projects/app",
			title: "Chat",
			messages: [
				userMessage("ses_a", "msg_1", "Open another agent"),
				assistantMessage("ses_a", "msg_2", "msg_1", [
					toolPart(
						START_AGENT_TOOL_NAME,
						{
							input: { title: "Migration helper", prompt: "Inspect migrations." },
							output: JSON.stringify({
								workSessionId: "wses_1",
								paneId: "pane_peer",
								chatId: "ses_peer",
								title: "Migration helper",
								placement: "group",
							}),
						},
						"call_start_2",
					),
					toolPart(
						OPEN_AGENT_TOOL_NAME,
						{
							input: { title: "Scratchpad" },
							output: JSON.stringify({
								workSessionId: "wses_1",
								paneId: "pane_missing",
								title: "Scratchpad",
								placement: "tab",
							}),
						},
						"call_open_1",
					),
					toolPart(
						START_AGENT_TOOL_NAME,
						{
							status: "error",
							input: { title: "Denied peer", prompt: "Should fail." },
							error: "Permission denied",
						},
						"call_start_err",
					),
					reply("Done."),
				]),
			],
		});
		const host = await renderChat({
			server,
			pane: agentPane({ id: "pane_first", object: chatPaneObject("ses_a") }),
			otherPanes: [agentPane({ id: "pane_peer", title: "Migration helper" })],
			chats: [chatSummary("ses_a")],
		});
		await expect.element(page.getByText("Done.")).toBeVisible();
		await expandAll();

		const rows = page.getByTestId("peer-agent-tool-row");
		await expect.element(rows).toHaveLength(3);
		await expect.poll(() => rows.nth(0).element().textContent).toContain("Started agent tab");
		await expect.element(rows.nth(0).getByText("Migration helper")).toBeVisible();
		await expect.poll(() => rows.nth(1).element().textContent).toContain("Opened agent tab");
		await expect.element(rows.nth(1).getByText("Scratchpad")).toBeVisible();
		await expect
			.poll(() => rows.nth(2).element().textContent)
			.toContain("Failed to start agent tab");
		await expect.element(rows.nth(2).getByText("Denied peer")).toBeVisible();

		// Only the still-open successful pane offers a focus button.
		const focusButtons = page.getByTestId("peer-agent-focus");
		await expect.element(focusButtons).toHaveLength(1);
		await focusButtons.click();

		const panes = host.host.main.kernelSdk.domainObjects.get(Panes)!;
		await vi.waitFor(() =>
			expect(panes.getState().byWorkSession.wses_1?.activePaneId).toBe("pane_peer"),
		);
	});

	it("pre-fills a newly opened agent pane's composer from open_agent without disturbing the calling pane", async () => {
		const server = new FakeKiloServer();
		server.addChat({
			id: "ses_a",
			directory: "/projects/app",
			title: "Chat",
			messages: [userMessage("ses_a", "msg_1", "Hello")],
		});
		const host = await renderChat({
			server,
			pane: agentPane({ id: "pane_first", object: chatPaneObject("ses_a") }),
			chats: [chatSummary("ses_a")],
		});
		const firstPane = page.getByTestId("pane-pane_first");
		await expect.element(firstPane.getByText("Hello")).toBeVisible();
		await userEvent.fill(firstPane.getByTestId("kilo-composer-input"), "Calling pane draft");

		const openTool = host.host.main.kernelSdk.extensions
			.list(Tool)
			.find((candidate) => candidate.key === `kilo.chat/${OPEN_AGENT_TOOL_ID}`)!;
		const context: ToolCallContext = {
			chatId: "ses_a",
			workSessionId: "wses_1",
			workspaceId: "w-app",
			callId: "call_open_draft",
			external: false,
			signal: new AbortController().signal,
		};
		const opened = (await openTool.implementation!.run(
			openTool.implementation!.input.parse({
				title: "Draft peer",
				draft: "Pre-filled prompt for the user",
			}),
			context,
		)) as { paneId: string };

		host.rerender();

		const peerPane = page.getByTestId(`pane-${opened.paneId}`);
		await expect
			.element(peerPane.getByTestId("kilo-composer-input"))
			.toHaveTextContent("Pre-filled prompt for the user");
		await expect
			.element(firstPane.getByTestId("kilo-composer-input"))
			.toHaveTextContent("Calling pane draft");
	});
});
