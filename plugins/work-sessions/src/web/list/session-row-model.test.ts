import { describe, expect, it } from "vitest";

import type { ChatSummary } from "@kilo-desktop/plugin-core/contracts";

import type { Pane, WorkSession, WorkSessionPanes } from "../../contracts";
import type { PaneKinds } from "../shared/pane-kinds";
import { buildSessionRowModel, indexChatsForSessionRows } from "./session-row-model";

const EMPTY_KINDS: PaneKinds = {
	byKey: new Map(),
	inSession: [],
	newSession: [],
	layoutKindOf: () => "tool",
};

function session(overrides: Partial<WorkSession> = {}): WorkSession {
	return {
		id: "ws-1",
		title: "Migrate invoices to v2",
		titleSource: "user",
		workspaceId: "w-1",
		directory: "/repo",
		branch: "main",
		isolation: "local",
		pinned: false,
		archived: false,
		archiveChangedAt: 0,
		createdAt: 1_000,
		updatedAt: 2_000,
		chatIds: [],
		...overrides,
	};
}

function chat(id: string, overrides: Partial<ChatSummary> = {}): ChatSummary {
	return {
		id,
		title: `Chat ${id}`,
		parentId: null,
		directory: "/repo",
		workSessionId: "ws-1",
		workspaceId: "w-1",
		worktreeBranch: null,
		workspaceFolders: [],
		createdAt: 1_000,
		updatedAt: 2_000,
		activity: {
			status: "idle",
			pendingPermissionIds: [],
			pendingQuestionIds: [],
		},
		...overrides,
	};
}

function sessionPanes(panes: Pane[], activePaneId: string | null): WorkSessionPanes {
	return {
		panes,
		activePaneId,
		layout: null,
		arrangement: "carousel",
	};
}

function pane(id: string, kind: string, overrides: Partial<Pane> = {}): Pane {
	return {
		id,
		kind,
		title: id,
		metadata: {},
		ordinal: 0,
		...overrides,
	};
}

describe("buildSessionRowModel", () => {
	it("builds a single-agent folded model with permission summary", () => {
		const chats = {
			c1: chat("c1", {
				title: "Rotate Stripe key",
				activity: {
					status: "idle",
					pendingPermissionIds: ["p1"],
					pendingQuestionIds: [],
					pendingPermissionLabel: "bash: stripe keys",
				},
			}),
		};
		const workSessionPanes = sessionPanes(
			[
				pane("p-agent", "kilo.chat/agent", {
					title: "Rotate Stripe key",
					object: { type: "kilo.core/chat", id: "c1" },
					status: "attention",
				}),
			],
			"p-agent",
		);

		const model = buildSessionRowModel({
			session: session({ chatIds: ["c1"] }),
			workSessionPanes,
			chats,
			kinds: EMPTY_KINDS,
			lastVisitedAt: 0,
		});

		expect(model.canUnfold).toBe(false);
		expect(model.activityTiles.map((tile) => tile.kind)).toEqual(["permission"]);
		expect(model.foldedSummary).toEqual([
			{ text: "Needs permission · bash: stripe keys", tone: "warning" },
		]);
		expect(model.agents[0]?.tileKind).toBe("permission");
	});

	it("orders multi-agent tiles by priority and summarizes waiting + working counts", () => {
		const chats = {
			c1: chat("c1", {
				title: "Add v2 handlers",
				activity: {
					status: "idle",
					pendingPermissionIds: ["perm-1"],
					pendingQuestionIds: [],
					pendingPermissionLabel: "bash: stripe listen",
				},
			}),
			c2: chat("c2", {
				title: "Run tests",
				activity: {
					status: "busy",
					workingSince: 1_500,
					pendingPermissionIds: [],
					pendingQuestionIds: [],
					currentAction: "Reading invoice.test.ts",
				},
			}),
			c3: chat("c3", {
				title: "Update docs",
				activity: {
					status: "idle",
					pendingPermissionIds: [],
					pendingQuestionIds: ["q-1"],
					pendingQuestionText: "Keep legacy v1 guide?",
				},
			}),
			c4: chat("c4", {
				title: "Audit v1 call sites",
				activity: {
					status: "idle",
					completedAt: 1_800,
					lastSummary: "Found 14 v1 call sites",
					pendingPermissionIds: [],
					pendingQuestionIds: [],
				},
			}),
		};
		const workSessionPanes = sessionPanes(
			[
				pane("pa4", "kilo.chat/agent", { object: { type: "kilo.core/chat", id: "c4" } }),
				pane("pa2", "kilo.chat/agent", { object: { type: "kilo.core/chat", id: "c2" } }),
				pane("pa3", "kilo.chat/agent", { object: { type: "kilo.core/chat", id: "c3" } }),
				pane("pa1", "kilo.chat/agent", { object: { type: "kilo.core/chat", id: "c1" } }),
			],
			"pa1",
		);

		const model = buildSessionRowModel({
			session: session(),
			workSessionPanes,
			chats,
			kinds: EMPTY_KINDS,
			lastVisitedAt: 2_000,
		});

		expect(model.activityTiles.map((tile) => tile.kind)).toEqual([
			"permission",
			"question",
			"working",
			"idle",
		]);
		expect(model.foldedSummary).toEqual([
			{ text: "2 waiting", tone: "warning", medium: true },
			{ text: " · ", tone: "muted" },
			{ text: "1 working", tone: "info" },
		]);
	});

	it("surfaces running terminals ahead of idle tabs and in folded summaries when no agents exist", () => {
		const workSessionPanes = sessionPanes(
			[
				pane("p-file", "kilo.files/files", { title: "handlers.ts" }),
				pane("p-term", "kilo.terminal/terminal", {
					title: "pnpm dev",
					status: "busy",
					metadata: { runningSince: "1500" },
				}),
			],
			"p-file",
		);

		const model = buildSessionRowModel({
			session: session(),
			workSessionPanes,
			chats: {},
			kinds: EMPTY_KINDS,
			lastVisitedAt: 0,
		});

		expect(model.agents).toHaveLength(0);
		expect(model.tabs.map((tab) => tab.pane.id)).toEqual(["p-term", "p-file"]);
		expect(model.activityTiles.map((tile) => tile.kind)).toEqual(["terminal-running"]);
		expect(model.foldedSummary).toEqual([{ text: "1 terminal running · pnpm dev", tone: "muted" }]);
	});

	it("collects nested subagents under their parent agent and reflects subagent counts", () => {
		const chats = {
			root: chat("root", {
				title: "Run billing test suite",
				activity: {
					status: "busy",
					workingSince: 1_500,
					pendingPermissionIds: [],
					pendingQuestionIds: [],
					currentAction: "Running tests",
				},
			}),
			sub1: chat("sub1", {
				parentId: "root",
				title: "vat-fixtures (@general)",
				updatedAt: 2_500,
				activity: {
					status: "idle",
					pendingPermissionIds: [],
					pendingQuestionIds: ["q1"],
					pendingQuestionText: "Regenerate EU VAT snapshots?",
				},
			}),
			sub2: chat("sub2", {
				parentId: "root",
				title: "webhook-tests (@general)",
				updatedAt: 2_400,
				activity: {
					status: "busy",
					workingSince: 1_800,
					pendingPermissionIds: [],
					pendingQuestionIds: [],
					currentAction: "Reading invoice.test.ts",
				},
			}),
			sub3: chat("sub3", {
				parentId: "root",
				title: "migration-check (@explore)",
				updatedAt: 2_300,
				activity: {
					status: "idle",
					completedAt: 2_300,
					lastSummary: "38 passed",
					pendingPermissionIds: [],
					pendingQuestionIds: [],
				},
			}),
		};

		const model = buildSessionRowModel({
			session: session({ chatIds: ["root"] }),
			workSessionPanes: undefined,
			chats,
			kinds: EMPTY_KINDS,
			lastVisitedAt: 0,
		});

		expect(model.agents).toHaveLength(1);
		expect(model.agents[0]?.tileKind).toBe("question");
		expect(model.agents[0]?.subagents.map((sub) => [sub.name, sub.state, sub.statusText])).toEqual([
			["vat-fixtures", "question", "Regenerate EU VAT snapshots?"],
			["webhook-tests", "working", "Reading invoice.test.ts"],
			["migration-check", "done", "38 passed"],
		]);
	});

	it("calls a session with no chats and no panes empty, with nothing to unfold", () => {
		const model = buildSessionRowModel({
			session: session({ chatIds: [] }),
			workSessionPanes: sessionPanes([], null),
			chats: {},
			kinds: EMPTY_KINDS,
			lastVisitedAt: 0,
		});

		expect(model.agents).toEqual([]);
		expect(model.activityTiles).toEqual([]);
		expect(model.foldedSummary).toEqual([{ text: "Empty session", tone: "faint" }]);
		expect(model.canUnfold).toBe(false);
	});

	it("marks a session's chats closed when its panes are known and none shows them", () => {
		const chats = {
			c1: chat("c1", { title: "First", updatedAt: 3_000 }),
			c2: chat("c2", { title: "Second", updatedAt: 2_000 }),
		};

		const model = buildSessionRowModel({
			session: session({ chatIds: ["c1", "c2"] }),
			workSessionPanes: sessionPanes([], null),
			chats,
			kinds: EMPTY_KINDS,
			lastVisitedAt: 0,
		});

		expect(model.agents.map((agent) => [agent.chatId, agent.closed])).toEqual([
			["c1", true],
			["c2", true],
		]);
		expect(model.activityTiles.map((tile) => tile.closed)).toEqual([true, true]);
		expect(model.foldedSummary).toEqual([{ text: "2 agents · none open", tone: "faint" }]);
		expect(model.canUnfold).toBe(true);
	});

	it("lists closed chats after the open agents, leaving them out of the folded tiles and summary", () => {
		const chats = {
			c1: chat("c1", { title: "Open one", updatedAt: 2_000 }),
			c2: chat("c2", { title: "Closed one", updatedAt: 3_000 }),
		};

		const model = buildSessionRowModel({
			session: session({ chatIds: ["c1", "c2"] }),
			workSessionPanes: sessionPanes(
				[pane("p1", "kilo.chat/agent", { object: { type: "kilo.core/chat", id: "c1" } })],
				"p1",
			),
			chats,
			kinds: EMPTY_KINDS,
			lastVisitedAt: 0,
		});

		expect(model.agents.map((agent) => [agent.chatId, agent.closed])).toEqual([
			["c1", false],
			["c2", true],
		]);
		expect(model.activityTiles.map((tile) => tile.key)).toEqual(["agent:p1"]);
		expect(model.foldedSummary).toEqual([{ text: "Open one", tone: "faint" }]);
		expect(model.canUnfold).toBe(true);
	});

	it("keeps a closed chat that needs attention in the folded tiles", () => {
		const chats = {
			c1: chat("c1", {
				activity: {
					status: "idle",
					pendingPermissionIds: ["p1"],
					pendingQuestionIds: [],
				},
			}),
		};

		const model = buildSessionRowModel({
			session: session({ chatIds: ["c1"] }),
			workSessionPanes: sessionPanes([], null),
			chats,
			kinds: EMPTY_KINDS,
			lastVisitedAt: 0,
		});

		expect(model.activityTiles.map((tile) => [tile.kind, tile.closed])).toEqual([
			["permission", false],
		]);
		expect(model.foldedSummary[0]?.tone).toBe("warning");
		expect(model.canUnfold).toBe(true);
	});

	it("does not call chats closed before the session's panes are known", () => {
		const model = buildSessionRowModel({
			session: session({ chatIds: ["c1"] }),
			workSessionPanes: undefined,
			chats: { c1: chat("c1") },
			kinds: EMPTY_KINDS,
			lastVisitedAt: 0,
		});

		expect(model.agents.map((agent) => agent.closed)).toEqual([false]);
	});

	it("keeps subagents in spawn order while their states change", () => {
		const idle = { status: "idle" as const, pendingPermissionIds: [], pendingQuestionIds: [] };
		const chats = {
			root: chat("root", {
				activity: { ...idle, status: "busy", workingSince: 1_000 },
			}),
			first: chat("first", {
				parentId: "root",
				title: "first",
				createdAt: 1_100,
				updatedAt: 3_000,
				activity: { ...idle, completedAt: 3_000, lastSummary: "Done" },
			}),
			second: chat("second", {
				parentId: "root",
				title: "second",
				createdAt: 1_200,
				updatedAt: 1_900,
				activity: { ...idle, pendingPermissionIds: ["p1"] },
			}),
			third: chat("third", {
				parentId: "root",
				title: "third",
				createdAt: 1_300,
				updatedAt: 2_500,
				activity: { ...idle, status: "busy", workingSince: 1_300 },
			}),
		};

		const model = buildSessionRowModel({
			session: session({ chatIds: ["root"] }),
			workSessionPanes: undefined,
			chats,
			kinds: EMPTY_KINDS,
			lastVisitedAt: 0,
		});

		expect(model.agents[0]?.subagents.map((sub) => sub.name)).toEqual(["first", "second", "third"]);
	});

	it("shows a just-spawned subagent as starting, not done, while its root works", () => {
		const idle = { status: "idle" as const, pendingPermissionIds: [], pendingQuestionIds: [] };
		const chats = {
			root: chat("root", { activity: { ...idle, status: "busy", workingSince: 1_000 } }),
			fresh: chat("fresh", { parentId: "root", title: "fresh", activity: idle }),
		};

		const model = buildSessionRowModel({
			session: session({ chatIds: ["root"] }),
			workSessionPanes: undefined,
			chats,
			kinds: EMPTY_KINDS,
			lastVisitedAt: 0,
		});

		expect(model.agents[0]?.subagents.map((sub) => [sub.state, sub.statusText])).toEqual([
			["working", "Starting…"],
		]);
	});

	it("treats a never-finished subagent as done once its root is idle", () => {
		const idle = { status: "idle" as const, pendingPermissionIds: [], pendingQuestionIds: [] };
		const chats = {
			root: chat("root", { activity: { ...idle, completedAt: 3_000 } }),
			old: chat("old", { parentId: "root", title: "old", activity: idle }),
		};

		const model = buildSessionRowModel({
			session: session({ chatIds: ["root"] }),
			workSessionPanes: undefined,
			chats,
			kinds: EMPTY_KINDS,
			lastVisitedAt: 0,
		});

		expect(model.agents[0]?.subagents.map((sub) => sub.state)).toEqual(["done"]);
	});

	it("keeps read idle agents single-line even when lastSummary is set, while preserving lastSummary for unread", () => {
		const chats = {
			c1: chat("c1", {
				title: "Completed without summary",
				activity: {
					status: "idle",
					completedAt: 1_500,
					pendingPermissionIds: [],
					pendingQuestionIds: [],
				},
			}),
			c2: chat("c2", {
				title: "Completed with summary",
				activity: {
					status: "idle",
					completedAt: 1_500,
					lastSummary: "Updated OpenAPI spec",
					pendingPermissionIds: [],
					pendingQuestionIds: [],
				},
			}),
			c3: chat("c3", {
				title: "Unread with summary",
				activity: {
					status: "idle",
					completedAt: 2_500,
					lastSummary: "All 38 tests passed",
					pendingPermissionIds: [],
					pendingQuestionIds: [],
				},
			}),
		};

		const model = buildSessionRowModel({
			session: session({ chatIds: ["c1", "c2", "c3"] }),
			workSessionPanes: undefined,
			chats,
			kinds: EMPTY_KINDS,
			lastVisitedAt: 2_000,
		});

		expect(model.agents.map((a) => [a.id, a.state, a.isDone, a.subtitle])).toEqual([
			["c1", "idle", true, null],
			["c2", "idle", true, null],
			["c3", "unread", false, "All 38 tests passed"],
		]);
	});

	it("unifies idle summaries around Ready and gates unfold on extra content", () => {
		const chats = {
			c1: chat("c1", { title: "Greeting and light chat" }),
			c2: chat("c2", { title: "Custom agent name" }),
		};

		const plain = buildSessionRowModel({
			session: session({ title: "Greeting and light chat", chatIds: ["c1"] }),
			workSessionPanes: undefined,
			chats: { c1: chats.c1 },
			kinds: EMPTY_KINDS,
			lastVisitedAt: 2_000,
		});
		expect(plain.foldedSummary).toEqual([{ text: "Ready", tone: "faint" }]);
		expect(plain.canUnfold).toBe(false);

		const renamed = buildSessionRowModel({
			session: session({ title: "Greeting and light chat", chatIds: ["c2"] }),
			workSessionPanes: undefined,
			chats: { c2: chats.c2 },
			kinds: EMPTY_KINDS,
			lastVisitedAt: 2_000,
		});
		expect(renamed.foldedSummary).toEqual([{ text: "Custom agent name", tone: "faint" }]);
		expect(renamed.canUnfold).toBe(false);

		const withTabs = buildSessionRowModel({
			session: session({ title: "Greeting and light chat", chatIds: ["c1"] }),
			workSessionPanes: sessionPanes(
				[
					pane("p-agent", "kilo.chat/agent", {
						title: "Greeting and light chat",
						object: { type: "kilo.core/chat", id: "c1" },
					}),
					pane("p-f1", "kilo.files/file", { title: "index.ts" }),
					pane("p-f2", "kilo.files/file", { title: "app.ts" }),
				],
				"p-agent",
			),
			chats,
			kinds: EMPTY_KINDS,
			lastVisitedAt: 2_000,
		});
		expect(withTabs.foldedSummary).toEqual([{ text: "Ready · 2 tabs", tone: "faint" }]);
		expect(withTabs.canUnfold).toBe(true);

		const multiIdle = buildSessionRowModel({
			session: session({ title: "Multi idle", chatIds: ["c1", "c2"] }),
			workSessionPanes: undefined,
			chats,
			kinds: EMPTY_KINDS,
			lastVisitedAt: 2_000,
		});
		expect(multiIdle.foldedSummary).toEqual([{ text: "2 agents · Ready", tone: "faint" }]);
		expect(multiIdle.canUnfold).toBe(true);

		const withRunningTerminal = buildSessionRowModel({
			session: session({ title: "Greeting and light chat", chatIds: ["c1"] }),
			workSessionPanes: sessionPanes(
				[
					pane("p-agent", "kilo.chat/agent", {
						title: "Greeting and light chat",
						object: { type: "kilo.core/chat", id: "c1" },
					}),
					pane("p-term", "kilo.terminal/terminal", {
						title: "pnpm dev",
						status: "busy",
						metadata: { runningSince: "1000" },
					}),
					pane("p-term-idle", "kilo.terminal/terminal", {
						title: "zsh",
					}),
				],
				"p-agent",
			),
			chats,
			kinds: EMPTY_KINDS,
			lastVisitedAt: 2_000,
		});
		expect(withRunningTerminal.activityTiles.map((tile) => tile.kind)).toEqual([
			"terminal-running",
			"idle",
		]);
		expect(withRunningTerminal.foldedSummary).toEqual([
			{ text: "1 terminal running · pnpm dev", tone: "muted" },
		]);
		expect(withRunningTerminal.canUnfold).toBe(true);
	});

	it("classifies chat-backed Plan panes as tabs rather than duplicate agent panes", () => {
		const chats = {
			c1: chat("c1", { title: "Implement OAuth" }),
		};
		const workSessionPanes = sessionPanes(
			[
				pane("p-agent", "kilo.chat/agent", {
					title: "Implement OAuth",
					object: { type: "kilo.core/chat", id: "c1" },
				}),
				pane("p-plan", "kilo.chat/plan", {
					title: "Plan",
					object: { type: "kilo.core/chat", id: "c1" },
				}),
			],
			"p-agent",
		);

		const model = buildSessionRowModel({
			session: session({ chatIds: ["c1"] }),
			workSessionPanes,
			chats,
			chatIndex: indexChatsForSessionRows(chats),
			kinds: EMPTY_KINDS,
			lastVisitedAt: 2_000,
		});

		expect(model.agents.map((agent) => agent.paneId)).toEqual(["p-agent"]);
		expect(model.tabs.map((tab) => tab.pane.id)).toEqual(["p-plan"]);
		expect(model.activityTiles).toHaveLength(1);
	});

	it("keeps historical idle subagents from earlier turns as done when the root starts a new turn", () => {
		const idle = { status: "idle" as const, pendingPermissionIds: [], pendingQuestionIds: [] };
		const chats = {
			root: chat("root", {
				createdAt: 1_000,
				activity: { ...idle, status: "busy", workingSince: 5_000 },
			}),
			historical: chat("historical", {
				parentId: "root",
				title: "older-subagent",
				createdAt: 2_000,
				activity: idle,
			}),
			currentTurn: chat("currentTurn", {
				parentId: "root",
				title: "fresh-subagent",
				createdAt: 5_100,
				activity: idle,
			}),
		};

		const model = buildSessionRowModel({
			session: session({ chatIds: ["root"] }),
			workSessionPanes: undefined,
			chats,
			chatIndex: indexChatsForSessionRows(chats),
			kinds: EMPTY_KINDS,
			lastVisitedAt: 0,
		});

		expect(model.agents[0]?.subagents.map((sub) => [sub.name, sub.state, sub.statusText])).toEqual([
			["older-subagent", "done", "Done"],
			["fresh-subagent", "working", "Starting…"],
		]);
	});
});
