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

const historyReads = (server: FakeKiloServer) =>
	server.requests.filter(
		(request) => request.method === "GET" && request.path.endsWith("/ses_c1/message"),
	).length;

describe("the subagent pane", () => {
	afterEach(() => vi.unstubAllGlobals());

	it("keeps the transcript while the conversation reloads", async () => {
		const { server, pane } = await openSubagentPane();
		const before = historyReads(server);
		server.historyReadDelayMs = 10_000_000;

		// A turn that ends with no reply makes every thread read its history again.
		server.emit("session.updated", { info: { id: "ses_c1", parentID: "ses_a" } });
		server.emit("session.status", { sessionID: "ses_c1", status: { type: "busy" } });
		server.emit("session.status", { sessionID: "ses_c1", status: { type: "idle" } });

		await vi.waitFor(() => expect(historyReads(server)).toBeGreaterThan(before));
		await expect.element(pane.getByText(LAST_REPLY)).toBeInTheDocument();
		await expect.element(page.getByTestId("subagent-pane-loading")).not.toBeInTheDocument();
	});

	it("survives output arriving faster than it can render", async () => {
		const { server, pane } = await openSubagentPane();
		const { finish: _finish, ...info } = assistantMessage("ses_c1", "msg_zz", `msg_${TURNS}_u`, [])
			.info as Record<string, unknown>;
		server.emit("session.status", { sessionID: "ses_c1", status: { type: "busy" } });
		server.emit("message.updated", { info: { ...info, time: { created: Date.now() + 1e6 } } });

		const base = { sessionID: "ses_c1", messageID: "msg_zz" };
		const EVENTS = 6000;
		for (let n = 1; n <= EVENTS; n++) {
			const partID = `prt_${Math.floor(n / 25)}`;
			if (n === 1 || n % 25 === 0) {
				server.emit("message.part.updated", {
					part: { ...base, id: partID, type: "text", text: "" },
				});
			} else if (n % 5 === 0) {
				server.emit("message.part.updated", {
					part: {
						...base,
						...toolPart(
							"bash",
							{ status: "running", input: { command: `echo ${n}` } },
							`call_${n}`,
						),
						id: `prt_tool_${n}`,
					},
				});
			} else {
				server.emit("message.part.delta", { ...base, partID, field: "text", delta: `word ${n} ` });
			}
			// Lets the stream deliver without giving the page time to settle.
			if (n % 50 === 0) await scheduler.postTask(() => {});
		}
		server.emit("message.part.updated", {
			part: { ...base, id: "prt_zz", type: "text", text: "The stream ended." },
		});

		await expect.element(pane.getByText("The stream ended.")).toBeInTheDocument();
	});
});
