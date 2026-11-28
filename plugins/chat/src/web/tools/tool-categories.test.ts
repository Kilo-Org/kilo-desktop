import { NotebookIcon } from "lucide-react";
import { describe, expect, it } from "vitest";

import {
	formatMcpServerLabel,
	formatToolDisplayName,
	getKindMeta,
	getMcpServerFromToolName,
	getSegmentStats,
	getToolCategory,
	isComposerProjectedTool,
	isDelegationTool,
	type ActivityPart,
} from "./tool-categories";

describe("getMcpServerFromToolName", () => {
	it("extracts the server prefix from MCP-style tool names", () => {
		expect(getMcpServerFromToolName("atlassian_getJiraIssue")).toBe("atlassian");
		expect(getMcpServerFromToolName("atlassian_getAccessibleAtlassianResources")).toBe("atlassian");
		expect(getMcpServerFromToolName("my-server_search")).toBe("my-server");
		expect(getMcpServerFromToolName("notebooks_create_cell")).toBe("notebooks");
	});

	it("ignores built-in tools even when they contain underscores", () => {
		expect(getMcpServerFromToolName("notebook_edit")).toBeUndefined();
		expect(getMcpServerFromToolName("semantic_search")).toBeUndefined();
		expect(getMcpServerFromToolName("plan_exit")).toBeUndefined();
	});

	it("ignores names without a server_tool shape", () => {
		expect(getMcpServerFromToolName("read")).toBeUndefined();
		expect(getMcpServerFromToolName("_orphan")).toBeUndefined();
		expect(getMcpServerFromToolName("atlassian_")).toBeUndefined();
	});
});

describe("asking activity grouping", () => {
	it("maps question tools into the asking category", () => {
		expect(getToolCategory("question")).toBe("asking");
		expect(isComposerProjectedTool("todowrite")).toBe(true);
	});

	it("labels live and completed question states", () => {
		expect(getKindMeta("asking").liveLabel({ count: 1, files: 0 })).toBe("Asking");
		expect(getKindMeta("asking").doneLabel({ count: 1, files: 0, question: "Next task" })).toBe(
			"Asked Next task",
		);
		expect(getKindMeta("asking").doneLabel({ count: 2, files: 0 })).toBe("Asked 2 questions");
	});

	it("pulls the question prompt into segment stats", () => {
		const parts: ActivityPart[] = [
			{
				type: "tool-call",
				toolName: "question",
				args: {
					questions: [{ header: "Next task", question: "What would you like to work on next?" }],
				},
				status: { type: "complete" },
			},
		];
		const stats = getSegmentStats(parts, {
			kind: "asking",
			indices: [0],
			running: false,
			requiresAction: false,
		});
		expect(stats.question).toBe("What would you like to work on next?");
	});

	it("falls back to the question's header, its count, or a bare prompt", () => {
		const question = (args: unknown) =>
			getSegmentStats([{ type: "tool-call", toolName: "question", args }], {
				kind: "asking",
				indices: [0],
				running: false,
				requiresAction: false,
			}).question;
		expect(question({ questions: [{ header: "Env" }] })).toBe("Env");
		expect(question({ questions: [{}, {}] })).toBe("2 questions");
		expect(question({ prompt: "Go on?" })).toBe("Go on?");
		expect(question("nope")).toBeUndefined();
	});
});

describe("terminal activity labels", () => {
	it("uses the command description for a single terminal tool", () => {
		const parts: ActivityPart[] = [
			{
				type: "tool-call",
				toolName: "shell",
				args: { command: "pnpm test", description: "Run unit tests" },
				status: { type: "running" },
			},
		];
		const stats = getSegmentStats(parts, {
			kind: "terminal",
			indices: [0],
			running: true,
			requiresAction: false,
		});

		expect(stats.commandSummary).toBe("Run unit tests");
		expect(getKindMeta("terminal").liveLabel(stats)).toBe("Running Run unit tests");
		expect(getKindMeta("terminal").doneLabel(stats)).toBe("Ran Run unit tests");
	});
});

describe("skill activity grouping", () => {
	it("maps the skill tool into its own category", () => {
		expect(getToolCategory("skill")).toBe("skill");
		expect(getToolCategory("Skill")).toBe("skill");
	});

	it("does not treat skill as an MCP server prefix", () => {
		expect(getMcpServerFromToolName("skill")).toBeUndefined();
	});

	it("labels live and completed skill states", () => {
		expect(getKindMeta("skill").liveLabel({ count: 1, files: 0, skill: "write-vitest" })).toBe(
			"Reading Skill",
		);
		expect(getKindMeta("skill").doneLabel({ count: 1, files: 0, skill: "write-vitest" })).toBe(
			"Read Skill",
		);
		expect(getKindMeta("skill").doneLabel({ count: 2, files: 0 })).toBe("Read 2 Skills");
	});

	it("pulls the skill name into segment stats", () => {
		const parts: ActivityPart[] = [
			{
				type: "tool-call",
				toolName: "skill",
				args: { id: "write-vitest" },
				status: { type: "complete" },
			},
		];
		const stats = getSegmentStats(parts, {
			kind: "skill",
			indices: [0],
			running: false,
			requiresAction: false,
		});
		expect(stats.skill).toBe("write-vitest");
	});

	it("omits a skill name when the subgroup loaded more than one", () => {
		const parts: ActivityPart[] = [
			{ type: "tool-call", toolName: "skill", args: { id: "write-vitest" } },
			{ type: "tool-call", toolName: "skill", args: { id: "write-e2e-test" } },
		];
		const stats = getSegmentStats(parts, {
			kind: "skill",
			indices: [0, 1],
			running: false,
			requiresAction: false,
		});
		expect(stats.skill).toBeUndefined();
		expect(getKindMeta("skill").doneLabel(stats)).toBe("Read 2 Skills");
	});
});

describe("subagent activity grouping", () => {
	it("presents board coordination as subagent activity rather than MCP tools", () => {
		expect(getToolCategory("board_read")).toBe("subagent");
		expect(getToolCategory("board_post")).toBe("subagent");
		expect(getMcpServerFromToolName("board_read")).toBeUndefined();
		expect(getMcpServerFromToolName("board_post")).toBeUndefined();
		expect(formatToolDisplayName("board_read")).toBe("Read agent messages");
		expect(formatToolDisplayName("board_post")).toBe("Message agents");
	});

	it("marks subagent calls as delegation tools", () => {
		expect(isDelegationTool("subagent")).toBe(true);
		expect(isDelegationTool("Subagent")).toBe(true);
	});

	it("labels live and completed subagent states", () => {
		expect(getKindMeta("subagent").liveLabel({ count: 1, files: 0 })).toBe("Delegating...");
		expect(
			getKindMeta("subagent").liveLabel({ count: 1, files: 0, task: "Explore auth flow" }),
		).toBe("Delegating Explore auth flow");
		expect(
			getKindMeta("subagent").doneLabel({ count: 1, files: 0, task: "Explore auth flow" }),
		).toBe("Delegated Explore auth flow");
		expect(getKindMeta("subagent").doneLabel({ count: 2, files: 0 })).toBe("Delegated 2 subagents");
	});

	it("pulls the task description into segment stats", () => {
		const parts: ActivityPart[] = [
			{
				type: "tool-call",
				toolName: "subagent",
				args: {
					description: "Explore auth flow",
					prompt: "Find how login works.",
					agent: "explore",
				},
				status: { type: "complete" },
			},
		];
		const stats = getSegmentStats(parts, {
			kind: "subagent",
			indices: [0],
			running: false,
			requiresAction: false,
		});
		expect(stats.task).toBe("Explore auth flow");
	});

	it("collapses whitespace in the task description", () => {
		const stats = getSegmentStats(
			[{ type: "tool-call", toolName: "subagent", args: { description: "  Audit\n login " } }],
			{ kind: "subagent", indices: [0], running: false, requiresAction: false },
		);
		expect(stats.task).toBe("Audit login");
	});

	it("falls back to the agent type when the description is missing", () => {
		const parts: ActivityPart[] = [
			{
				type: "tool-call",
				toolName: "subagent",
				args: { prompt: "Review the diff.", agent: "code-reviewer" },
			},
		];
		const stats = getSegmentStats(parts, {
			kind: "subagent",
			indices: [0],
			running: false,
			requiresAction: false,
		});
		expect(stats.task).toBe("code-reviewer");
	});

	it("omits a task description when the subgroup launched more than one", () => {
		const parts: ActivityPart[] = [
			{ type: "tool-call", toolName: "subagent", args: { description: "Explore auth" } },
			{ type: "tool-call", toolName: "subagent", args: { description: "Review the patch" } },
		];
		const stats = getSegmentStats(parts, {
			kind: "subagent",
			indices: [0, 1],
			running: false,
			requiresAction: false,
		});
		expect(stats.task).toBeUndefined();
		expect(getKindMeta("subagent").doneLabel(stats)).toBe("Delegated 2 subagents");
	});
});

describe("terminal activity labels", () => {
	it("shows the command count for multiple terminal tools", () => {
		const parts: ActivityPart[] = [
			{ type: "tool-call", toolName: "shell", args: { command: "pnpm lint" } },
			{ type: "tool-call", toolName: "shell", args: { command: "pnpm test" } },
		];
		const stats = getSegmentStats(parts, {
			kind: "terminal",
			indices: [0, 1],
			running: true,
			requiresAction: false,
		});

		expect(stats.commandSummary).toBeUndefined();
		expect(getKindMeta("terminal").liveLabel(stats)).toBe("Running 2 commands");
		expect(getKindMeta("terminal").doneLabel(stats)).toBe("Ran 2 commands");
	});
});

describe("MCP activity grouping", () => {
	it("labels MCP servers in title case", () => {
		expect(formatMcpServerLabel("atlassian")).toBe("Atlassian");
		expect(formatMcpServerLabel("my-server")).toBe("My Server");
		expect(getKindMeta("mcp:atlassian").doneLabel({ count: 2, files: 0 })).toBe("Atlassian");
		expect(getKindMeta("mcp:atlassian").icon).not.toBe(NotebookIcon);
	});

	it("presents notebooks as a Notebook group with the notebook tab icon", () => {
		expect(getMcpServerFromToolName("notebooks_create_cell")).toBe("notebooks");
		const meta = getKindMeta("mcp:notebooks");
		expect(meta.label).toBe("Notebook");
		expect(meta.icon).toBe(NotebookIcon);
		expect(meta.liveLabel({ count: 1, files: 0 })).toBe("Notebook...");
		expect(meta.doneLabel({ count: 1, files: 0 })).toBe("Notebook");
		expect(meta.circleClassName).toContain("teal");
	});

	it("uses the tool display name for a single notebooks tool", () => {
		const parts: ActivityPart[] = [
			{
				type: "tool-call",
				toolName: "notebooks_create_cell",
				status: { type: "running" },
			},
		];
		const stats = getSegmentStats(parts, {
			kind: "mcp:notebooks",
			indices: [0],
			running: true,
			requiresAction: false,
		});

		expect(stats.tool).toBe("Create cell");
		expect(getKindMeta("mcp:notebooks").liveLabel(stats)).toBe("Notebook Create cell...");
		expect(getKindMeta("mcp:notebooks").doneLabel(stats)).toBe("Notebook Create cell");
	});

	it("keeps the group label when more than one notebooks tool is running", () => {
		const parts: ActivityPart[] = [
			{ type: "tool-call", toolName: "notebooks_create_cell" },
			{ type: "tool-call", toolName: "notebooks_execute_cell" },
		];
		const stats = getSegmentStats(parts, {
			kind: "mcp:notebooks",
			indices: [0, 1],
			running: true,
			requiresAction: false,
		});

		expect(stats.tool).toBeUndefined();
		expect(getKindMeta("mcp:notebooks").liveLabel(stats)).toBe("Notebook...");
		expect(getKindMeta("mcp:notebooks").doneLabel(stats)).toBe("Notebook");
	});

	it("gives notebooks tools display names without the server prefix", () => {
		expect(formatToolDisplayName("notebooks_create_notebook")).toBe("Create notebook");
		expect(formatToolDisplayName("notebooks_connect_notebook")).toBe("Connect notebook");
		expect(formatToolDisplayName("notebooks_execute_cell")).toBe("Run cell");
		expect(formatToolDisplayName("notebooks_brand_new_tool")).toBe("Brand new tool");
		expect(formatToolDisplayName("atlassian_getJiraIssue")).toBe("Get jira issue");
		expect(formatToolDisplayName("shell")).toBe("shell");
	});
});
