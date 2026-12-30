import { act } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";

import { chatPaneObject, SUBAGENT_PANE_KIND, subagentPaneId } from "../../contracts";
import { agentPane, chatSummary } from "../../test/chat-host";
import { assistantMessage, FakeKiloServer, userMessage } from "../../test/fake-kilo-server";
import { longSession } from "../../test/long-session";
import { renderChat } from "../../test/render-chat";
import { toolPart } from "../../test/transcript";

const TURNS = 60;
const LAST_REPLY = `Final answer for turn ${TURNS}.`;

/** A chat with one running subagent, whose pane is open beside it. */
async function openSubagentPane() {
	const server = new FakeKiloServer();
	server.addChat({
		id: "ses_a",
		directory: "/projects/app",
		title: "Chat",
		messages: [
			userMessage("ses_a", "msg_1", "Audit"),
			assistantMessage("ses_a", "msg_2", "msg_1", [
				toolPart(
					"task",
					{
						status: "running",
						input: { description: "Audit", subagent_type: "explore" },
						metadata: { sessionId: "ses_c1" },
					},
					"call_1",
				),
			]),
		],
	});
	server.addChat({
		id: "ses_c1",
		directory: "/projects/app",
		title: "Child",
		messages: longSession("ses_c1", TURNS),
	});
	await renderChat({
		server,
		pane: agentPane({ object: chatPaneObject("ses_a") }),
		chats: [chatSummary("ses_a")],
		otherPanes: [
			{
				id: subagentPaneId("ses_c1"),
				kind: SUBAGENT_PANE_KIND,
				title: "Audit",
				object: chatPaneObject("ses_c1"),
				metadata: { chatId: "ses_a" },
				ordinal: 1,
			},
		],
	});
	const pane = page.getByTestId("kilo-subagent-pane");
	await expect.element(pane.getByText(LAST_REPLY)).toBeInTheDocument();
	return { server, pane };
}

/** Loads of the subagent's history, not counting the older pages each one goes on to read. */
const historyLoads = (server: FakeKiloServer) =>
	server
		.requestsTo("GET", "/session/ses_c1/message")
		.filter((request) => !request.search.has("before")).length;

describe("the subagent pane", () => {
	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});

	it("keeps the transcript while the conversation reloads", async () => {
		const { server, pane } = await openSubagentPane();
		// The chat's thread and the pane's each load it once.
		await vi.waitFor(() => expect(historyLoads(server)).toBe(2));
		server.historyReadDelayMs = 10_000_000;

		// A turn that ends with no reply makes every thread read its history again.
		server.emit("session.updated", { info: { id: "ses_c1", parentID: "ses_a" } });
		server.emit("session.status", { sessionID: "ses_c1", status: { type: "busy" } });
		server.emit("session.status", { sessionID: "ses_c1", status: { type: "idle" } });

		await vi.waitFor(() => expect(historyLoads(server)).toBe(4));
		await expect.element(pane.getByText(LAST_REPLY)).toBeInTheDocument();
		await expect.element(page.getByTestId("subagent-pane-loading")).not.toBeInTheDocument();
	});

	// Output arriving faster than the pane renders reaches React's nested-update limit, which
	// throws. How much that takes depends on the machine, so this checks what prevents it.
	it("holds fast output back, then shows all of it at once", async () => {
		// From before the pane opens, so no wait it starts while loading runs on real time.
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		const { server, pane } = await openSubagentPane();

		for (let n = 1; n <= 5; n++) {
			const { info, parts } = userMessage("ses_c1", `msg_zz_${n}`, `Streamed prompt ${n}.`);
			const created = Date.now() + 1e6 + n;
			server.emit("message.updated", { info: { ...info, time: { created } } });
			for (const part of parts) server.emit("message.part.updated", { part });
		}
		// Prompts aren't held back, so this one showing means the output before it arrived.
		server.askPermission("ses_c1", { id: "per_1", permission: "bash" });
		await expect.element(pane.getByTestId("subagent-pane-prompt")).toBeVisible();
		await act(() => vi.advanceTimersByTime(50));
		expect(pane.getByText(/Streamed prompt/).elements()).toHaveLength(0);

		await act(() => vi.advanceTimersByTime(100));
		await expect.element(pane.getByText("Streamed prompt 5.")).toBeInTheDocument();
		expect(pane.getByText(/Streamed prompt/).elements()).toHaveLength(5);
	});
});
