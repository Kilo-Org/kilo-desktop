import { describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";

import { Models, Tool, type ToolCallContext } from "@kilo-desktop/plugin-core/contracts";
import { Panes } from "@kilo-desktop/plugin-work-sessions/contracts";

import {
	chatPaneObject,
	Drafts,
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
	it("shows title, placement, mode, model, effort and initial prompt on a start_agent permission card", async () => {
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
								model: "acme/deep-2",
								variant: "high",
								placement: "group",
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
		const detail = page.getByTestId("start-agent-permission-detail");
		await expect.element(detail).toBeVisible();
		await expect.element(detail.getByText("New tab group")).toBeVisible();
		await expect.element(detail.getByText("architect")).toBeVisible();
		await expect.element(detail.getByText("Deep Two")).toBeVisible();
		await expect.element(detail.getByText("high")).toBeVisible();
		await expect
			.element(detail.getByText("Audit the test suite and list slow specs."))
			.toBeVisible();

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

	it("renders peer agent tool rows and focuses the opened pane when clicked", async () => {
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
					reply("Opened both tabs."),
				]),
			],
		});
		const host = await renderChat({
			server,
			pane: agentPane({ id: "pane_first", object: chatPaneObject("ses_a") }),
			otherPanes: [agentPane({ id: "pane_peer", title: "Migration helper" })],
			chats: [chatSummary("ses_a")],
		});
		await expect.element(page.getByText("Opened both tabs.")).toBeVisible();
		await expandAll();

		const rows = page.getByTestId("peer-agent-tool-row");
		await expect.element(rows).toHaveLength(2);
		await expect.poll(() => rows.nth(0).element().textContent).toContain("Started agent tab");
		await expect.element(rows.nth(0).getByText("Migration helper")).toBeVisible();
		await expect.poll(() => rows.nth(1).element().textContent).toContain("Opened agent tab");
		await expect.element(rows.nth(1).getByText("Scratchpad")).toBeVisible();

		// Only the still-open pane offers a focus button.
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

		// Re-render the host so the newly opened pane mounts alongside the calling pane.
		host.rerender();

		const peerPane = page.getByTestId(`pane-${opened.paneId}`);
		await expect
			.element(peerPane.getByTestId("kilo-composer-input"))
			.toHaveTextContent("Pre-filled prompt for the user");
		await expect
			.element(firstPane.getByTestId("kilo-composer-input"))
			.toHaveTextContent("Calling pane draft");
	});

	it("pre-selects a requested model and effort in a draft pane opened by open_agent without changing global preferences", async () => {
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
		await expect.element(page.getByText("Hello")).toBeVisible();

		const openTool = host.host.main.kernelSdk.extensions
			.list(Tool)
			.find((candidate) => candidate.key === `kilo.chat/${OPEN_AGENT_TOOL_ID}`)!;
		const context: ToolCallContext = {
			chatId: "ses_a",
			workSessionId: "wses_1",
			workspaceId: "w-app",
			callId: "call_open_model",
			external: false,
			signal: new AbortController().signal,
		};
		const opened = (await openTool.implementation!.run(
			openTool.implementation!.input.parse({
				title: "Deep thinker",
				draft: "Analyze the architecture",
				model: "deep 2",
				variant: "high",
			}),
			context,
		)) as { paneId: string };

		host.rerender();

		const peerPane = page.getByTestId(`pane-${opened.paneId}`);
		await expect
			.element(peerPane.getByTestId("kilo-composer-input"))
			.toHaveTextContent("Analyze the architecture");
		const trigger = peerPane.getByTestId("kilo-model-selector-trigger");
		await expect.element(trigger.getByText("Deep Two")).toBeVisible();
		await expect.element(trigger.getByText("High")).toBeInTheDocument();

		const models = host.host.main.kernelSdk.domainObjects.get(Models)!;
		expect(models.getState().preferences.preferred).toBeUndefined();

		const sendButton = peerPane.getByTestId("kilo-composer-send");
		await expect.element(sendButton).toBeEnabled();
		await sendButton.click();
		await expect
			.poll(() => host.server.requestsTo("POST", "/session/ses_new_1/prompt_async")[0]?.body)
			.toMatchObject({
				model: { providerID: "acme", modelID: "deep-2" },
				variant: "high",
			});
		const drafts = host.host.main.kernelSdk.domainObjects.get(Drafts)!;
		await vi.waitFor(() =>
			expect(drafts.getState().drafts.wses_1?.paneSelections?.[opened.paneId]).toBeUndefined(),
		);
	});
});
