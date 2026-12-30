import { afterEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";

import { chatPaneObject, SUBAGENT_PANE_KIND, subagentPaneId } from "../../contracts";
import { agentPane, chatSummary } from "../../test/chat-host";
import { assistantMessage, FakeKiloServer, userMessage } from "../../test/fake-kilo-server";
import { longSession } from "../../test/long-session";
import { renderChat } from "../../test/render-chat";
import { toolPart } from "../../test/transcript";
import { TRANSCRIPT_UPDATE_INTERVAL_MS } from "./SubagentPane";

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

	// Output arriving faster than the pane renders reaches React's nested-update limit, which
	// throws. How much that takes depends on the machine, so this checks the rate that prevents it.
	it("shows fast output at a bounded rate, ending on the last of it", async () => {
		const { server, pane } = await openSubagentPane();
		const sizes = new Set<number>();
		const observer = new MutationObserver(() => {
			const prompts = (pane.element().textContent ?? "").matchAll(/Streamed prompt (\d+)\./g);
			sizes.add(Math.max(0, ...[...prompts].map(([, n]) => Number(n))));
		});
		observer.observe(pane.element(), { childList: true, characterData: true, subtree: true });
		const startedAt = performance.now();

		const PROMPTS = 60;
		for (let n = 1; n <= PROMPTS; n++) {
			const { info, parts } = userMessage("ses_c1", `msg_zz_${n}`, `Streamed prompt ${n}.`);
			const created = Date.now() + 1e6 + n;
			server.emit("message.updated", { info: { ...info, time: { created } } });
			for (const part of parts) server.emit("message.part.updated", { part });
			await new Promise(requestAnimationFrame);
		}
		await expect.element(pane.getByText(`Streamed prompt ${PROMPTS}.`)).toBeInTheDocument();
		observer.disconnect();

		const intervals = (performance.now() - startedAt) / TRANSCRIPT_UPDATE_INTERVAL_MS;
		expect(sizes.size).toBeLessThanOrEqual(intervals + 2);
	});
});
