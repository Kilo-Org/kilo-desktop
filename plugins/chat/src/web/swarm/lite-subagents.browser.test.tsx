import { render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";

import { KernelProvider, RenderContribution } from "@kilo-desktop/kernel/web";
import type { ChatSummary } from "@kilo-desktop/plugin-core/contracts";
import {
	WorkSessionDecoration,
	type WorkSessionDecorationProps,
} from "@kilo-desktop/plugin-work-sessions/contracts";

import { chatPaneObject, SUBAGENT_PANE_KIND, subagentPaneId } from "../../contracts";
import { agentPane, chatSummary, workSession } from "../../test/chat-host";
import { assistantMessage, FakeKiloServer, userMessage } from "../../test/fake-kilo-server";
import { renderChat } from "../../test/render-chat";
import { toolPart } from "../../test/transcript";
import { useSwarmBoardStore } from "./swarm-board-store";
import { DEFAULT_SWARM_PREFERENCES, useSwarmPreferences } from "./swarm-preferences";

const WAIT = { timeout: 15_000 };

let root = "";
let rootCount = 0;
const worker = (n: number) => `${root}_w${n}`;

beforeEach(() => {
	rootCount += 1;
	root = `ses_lite${rootCount}`;
	useSwarmBoardStore.setState({ seen: {}, focus: {} });
	useSwarmPreferences.setState({ ...DEFAULT_SWARM_PREFERENCES, autoOpen: "never" });
});

const NAMES = ["Scout", "Auditor", "Scribe", "Mapper", "Tester", "Linter", "Archivist"];

/** The first worker finished with a result; the rest still work. */
const statusOf = (n: number) => (n === 1 ? "completed" : "running");

const task = (n: number) =>
	toolPart(
		"task",
		{
			status: statusOf(n),
			input: { description: NAMES[n - 1], subagent_type: "explore" },
			output:
				statusOf(n) === "completed"
					? "task_id: x\n\n<task_result>\nFound 3 call sites\nMore\n</task_result>"
					: undefined,
			metadata: { sessionId: worker(n) },
		},
		`call_${n}`,
	);

function delegatingServer(count: number) {
	const fake = new FakeKiloServer();
	fake.addChat({
		id: root,
		directory: "/projects/app",
		title: "Map conda",
		messages: [
			userMessage(root, "msg_1", "Map the bridge"),
			assistantMessage(
				root,
				"msg_2",
				"msg_1",
				Array.from({ length: count }, (_, index) => task(index + 1)),
			),
		],
	});
	for (let n = 1; n <= count; n += 1) {
		fake.addChat({
			id: worker(n),
			directory: "/projects/app",
			title: NAMES[n - 1]!,
			messages:
				n === 2
					? [
							userMessage(worker(n), `msg_w${n}_1`, "Audit"),
							assistantMessage(worker(n), `msg_w${n}_2`, `msg_w${n}_1`, [
								toolPart(
									"bash",
									{ status: "running", input: { command: "pnpm test" } },
									"call_bash",
								),
							]),
						]
					: [],
		});
	}
	return fake;
}

const team = (count: number): ChatSummary[] => [
	chatSummary(root, { title: "Map conda" }),
	...Array.from({ length: count }, (_, index) =>
		chatSummary(worker(index + 1), {
			parentId: root,
			title: `${NAMES[index]!} (@explore subagent)`,
			createdAt: index + 2,
			activity:
				index === 0
					? {
							status: "idle",
							completedAt: 100,
							pendingPermissionIds: [],
							pendingQuestionIds: [],
						}
					: { status: "busy", pendingPermissionIds: [], pendingQuestionIds: [] },
		}),
	),
];

async function showLite(count = 7) {
	const fake = delegatingServer(count);
	const host = await renderChat({
		server: fake,
		pane: agentPane({ object: chatPaneObject(root) }),
		chats: team(count),
		boards: { [root]: { ownerChatId: root, revision: 0, messages: [], hasMore: false } },
		workSession: workSession({ chatIds: [root] }),
		swarmEnabled: false,
	});
	await vi.waitFor(() => expect(fake.openStreams).toBe(1), WAIT);
	for (let n = 2; n <= count; n += 1) {
		fake.emit("session.status", { sessionID: worker(n), status: { type: "busy" } });
	}
	return { fake, host };
}

const lite = () => page.getByTestId("kilo-lite-subagents");
const rows = () => lite().getByTestId("kilo-lite-subagent");
const text = (locator: ReturnType<typeof rows>) => locator.element().textContent;
const toggle = () => lite().getByTestId("kilo-lite-subagents-toggle");

describe("subagents with the Swarm Board off", () => {
	it("counts the delegations in a header and lists the first four", async () => {
		await showLite();

		await expect
			.element(toggle(), WAIT)
			.toHaveTextContent("Delegated to 7 subagents · 6 working · 1 done");
		await expect.element(toggle()).toHaveAttribute("aria-expanded", "true");
		await expect.poll(() => rows().elements().length, WAIT).toBe(4);
		await expect.element(rows().nth(0)).toHaveTextContent("ScoutDone · Found 3 call sites");
		await expect.element(rows().nth(0)).toHaveAttribute("data-status", "done");
		await expect.element(rows().nth(1)).toHaveAttribute("data-status", "working");
		await expect.poll(() => text(rows().nth(1)), WAIT).toBe("AuditorBash · pnpm test");
		await expect.element(rows().nth(2)).toHaveTextContent("ScribeThinking");
		await expect
			.element(lite().getByTestId("kilo-lite-subagents-more"))
			.toHaveTextContent("+3 more");
	});

	it("expands the rest in place, and collapses from the header", async () => {
		await showLite();
		await expect.poll(() => rows().elements().length, WAIT).toBe(4);

		await lite().getByTestId("kilo-lite-subagents-more").click();

		await expect.poll(() => rows().elements().length).toBe(7);
		await expect.poll(() => text(rows().nth(6))).toBe("ArchivistThinking");
		expect(lite().getByTestId("kilo-lite-subagents-more").elements()).toHaveLength(0);

		await toggle().click();
		await expect.element(toggle()).toHaveAttribute("aria-expanded", "false");
		expect(rows().elements()).toHaveLength(0);

		await toggle().click();
		await expect.poll(() => rows().elements().length).toBe(7);
	});

	it("opens a subagent's pane from its arrow", async () => {
		const { host } = await showLite();

		await page.getByRole("button", { name: "Open Auditor" }).click();

		expect(host.sessions.calls.open).toHaveBeenCalledWith(
			expect.objectContaining({
				kind: SUBAGENT_PANE_KIND,
				paneId: subagentPaneId(worker(2)),
				title: "Auditor",
			}),
		);
	});

	it("shows no swarm card, composer shelf, strip or delegation rows", async () => {
		await showLite();
		await expect.poll(() => rows().elements().length, WAIT).toBe(4);

		expect(page.getByTestId("kilo-swarm-card").elements()).toHaveLength(0);
		expect(page.getByTestId("kilo-composer-swarm-shelf").elements()).toHaveLength(0);
		expect(page.getByTestId("kilo-composer-subagents").elements()).toHaveLength(0);
		expect(page.getByTestId("kilo-delegation-group-toggle").elements()).toHaveLength(0);
	});

	it("leaves the session list without its swarm glyph", async () => {
		const { host } = await showLite();
		await expect.poll(() => rows().elements().length, WAIT).toBe(4);
		const renderer = host.host.renderer;
		const contribution = renderer.extensions
			.list(WorkSessionDecoration)
			.find((candidate) => candidate.key === "kilo.chat/swarm");
		render(
			<KernelProvider kernel={renderer}>
				<RenderContribution<WorkSessionDecorationProps>
					contribution={contribution!}
					props={{ workSession: workSession({ chatIds: [root] }) }}
				/>
			</KernelProvider>,
		);

		expect(page.getByTestId("kilo-swarm-session-decoration").elements()).toHaveLength(0);
	});
});
