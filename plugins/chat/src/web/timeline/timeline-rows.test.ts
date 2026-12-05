import type {
	SessionMessageAssistant,
	SessionMessageAssistantTool,
	SessionMessageInfo,
} from "@kilocode/client";
import { describe, expect, it } from "vitest";

import { SIGN_IN_REQUIRED_TOOL_ERROR_CODE } from "@kilo-desktop/plugin-core/contracts";

import { HTML_RENDER_TOOL_NAME } from "../../contracts";
import type { OutboxEntry, SessionInteractions } from "../runtime/store/types";
import {
	assistant,
	idle,
	permissionRequest,
	questionForm,
	runningTool,
	SESSION_ID,
	streamingAssistant,
	subagentTool,
	text,
	tool,
	user,
} from "../runtime/store/test-fixtures";
import { resolvePart } from "./timeline-parts";
import {
	buildTimelineRows,
	type TimelineInput,
	type TimelineOptions,
	type TimelineRow,
} from "./timeline-rows";

const reasoning = (value: string, completed = true) => ({
	type: "reasoning" as const,
	text: value,
	time: completed ? { created: 1, completed: 2 } : { created: 1 },
});

const page = (id: string): SessionMessageAssistantTool =>
	tool(id, HTML_RENDER_TOOL_NAME, { title: "Chart", html: "<p>chart</p>" });

const failedPage = (id: string): SessionMessageAssistantTool =>
	tool(
		id,
		HTML_RENDER_TOOL_NAME,
		{ title: "Chart", html: "<p>chart</p>" },
		{
			error: { type: "unknown", message: "boom" },
		},
	);

/** A completed step that ends its turn with an answer. */
const answer = (id: string, content: SessionMessageAssistant["content"]) =>
	assistant(id, content, { finish: "stop" });

const signInMessage = (audience: "kilo" | "external") =>
	`${SIGN_IN_REQUIRED_TOOL_ERROR_CODE} The ${audience} caller is not signed in to Kilo.`;

const NO_INTERACTIONS: SessionInteractions = {
	permissions: { pending: {}, resolved: {} },
	questions: { pending: {}, answered: {}, rejected: {} },
};

/** A readable outline of rows: what each shows and which parts it names. */
type Outline = string | { readonly fold: readonly Outline[]; readonly interrupted?: true };

const refName = (ref: { messageID: string; partID: string }) =>
	ref.partID.startsWith("#") ? `${ref.messageID}${ref.partID}` : ref.partID;

function outline(rows: readonly TimelineRow[]): Outline[] {
	return rows.map((row): Outline => {
		switch (row.type) {
			case "UserMessage":
				return row.outbox ? `pending ${row.outbox.kind} ${row.messageID}` : `user ${row.messageID}`;
			case "TurnDivider":
				return "divider";
			case "TurnWorkFold":
				return row.interrupted
					? { fold: outline(row.children), interrupted: true }
					: { fold: outline(row.children) };
			case "ActivityGroup":
				return `activity ${row.segments
					.map((segment) => `${segment.kind}(${segment.refs.map(refName).join(" ")})`)
					.join(" ")}`;
			case "DelegationGroup":
				return `delegation(${row.refs.map(refName).join(" ")})`;
			case "AssistantText":
				return `text ${refName(row.ref)}`;
			case "StandaloneTool":
				return `tool ${refName(row.ref)}`;
			case "HoistedPart":
				return `hoisted ${row.content} ${refName(row.ref)}`;
			case "Error":
				return row.text ? `${row.outcome}: ${row.text}` : row.outcome;
			case "Compaction":
				return `compaction ${row.messageID} ${row.status}`;
		}
	});
}

const rows = (
	messages: readonly SessionMessageInfo[],
	input: Omit<TimelineInput, "messages"> = {},
	options?: TimelineOptions,
) => buildTimelineRows({ messages, ...input }, options);

/** The rows of one prompt answered by `steps`, without the prompt row. */
const turn = (
	steps: readonly SessionMessageInfo[],
	input: Omit<TimelineInput, "messages"> = {},
	options?: TimelineOptions,
) => outline(rows([user("msg_u"), ...steps], input, options)).slice(1);

const live = { running: true } as const;

describe("buildTimelineRows: grouping while a turn runs", () => {
	it("shows a page in place, splitting the activity around it", () => {
		expect(
			turn(
				[
					streamingAssistant("msg_a", [
						tool("read-1", "read"),
						page("page-1"),
						tool("read-2", "read"),
					]),
				],
				live,
			),
		).toEqual(["activity reading(read-1)", "tool page-1", "activity reading(read-2)"]);
	});

	it("hides calls the composer projects (the task list)", () => {
		expect(
			turn(
				[streamingAssistant("msg_a", [tool("todo-1", "todowrite"), tool("todo-2", "todowrite")])],
				live,
			),
		).toEqual([]);
	});

	it("keeps same-kind tools in one group across model steps", () => {
		expect(
			turn(
				[
					assistant("msg_a", [tool("web-1", "websearch")]),
					streamingAssistant("msg_b", [tool("web-2", "webfetch")]),
				],
				live,
			),
		).toEqual(["activity web(web-1 web-2)"]);
	});

	it("does not bridge an activity group across visible text", () => {
		expect(
			turn(
				[
					assistant("msg_a", [tool("web-1", "websearch")]),
					streamingAssistant("msg_b", [text("Interim result"), tool("web-2", "webfetch")]),
				],
				live,
			),
		).toEqual(["activity web(web-1)", "text msg_b#0", "activity web(web-2)"]);
	});

	it("starts a new segment, not a new group, when the activity kind changes", () => {
		expect(
			turn(
				[
					assistant("msg_a", [tool("web-1", "websearch")]),
					streamingAssistant("msg_b", [tool("shell-1", "shell")]),
				],
				live,
			),
		).toEqual(["activity web(web-1) terminal(shell-1)"]);
	});

	it("seals consecutive delegations into their own group, apart from surrounding work", () => {
		expect(
			turn(
				[
					streamingAssistant("msg_a", [
						tool("read-1", "read"),
						subagentTool("subagent-1", "ses_child_1"),
						subagentTool("subagent-2", "ses_child_2"),
						tool("read-2", "read"),
					]),
				],
				live,
			),
		).toEqual([
			"activity reading(read-1)",
			"delegation(subagent-1 subagent-2)",
			"activity reading(read-2)",
		]);
	});

	it("keeps a delegation run together across steps and parts that render nothing", () => {
		expect(
			turn(
				[
					assistant("msg_a", [subagentTool("subagent-1", "ses_child_1")]),
					streamingAssistant("msg_b", [
						text("  "),
						reasoning(" "),
						subagentTool("subagent-2", "ses_child_2"),
					]),
				],
				live,
			),
		).toEqual(["delegation(subagent-1 subagent-2)"]);
	});

	it("starts a new delegation group after visible work", () => {
		expect(
			turn(
				[
					streamingAssistant("msg_a", [
						subagentTool("subagent-1", "ses_child_1"),
						text("Reviewing the first result"),
						subagentTool("subagent-2", "ses_child_2"),
					]),
				],
				live,
			),
		).toEqual(["delegation(subagent-1)", "text msg_a#1", "delegation(subagent-2)"]);
	});

	it("groups a tool whose successful output only mentions a sign-in marker", () => {
		expect(
			turn(
				[
					streamingAssistant("msg_a", [
						tool("read-1", "read"),
						tool("shell-1", "shell", {}, signInMessage("kilo")),
						tool(
							"conda-1",
							"desktop_environments_conda_envs_list",
							{},
							`found ${signInMessage("external")}`,
						),
					]),
				],
				live,
			),
		).toEqual(["activity reading(read-1) terminal(shell-1) mcp:desktop(conda-1)"]);
	});

	it("keeps a tool the host renders standalone on its own row", () => {
		expect(
			turn(
				[streamingAssistant("msg_a", [tool("read-1", "read"), tool("app-1", "weather_forecast")])],
				live,
				{
					isStandaloneTool: (candidate) => candidate.name === "weather_forecast",
				},
			),
		).toEqual(["activity reading(read-1)", "tool app-1"]);
	});
});

describe("buildTimelineRows: a settled turn's work fold", () => {
	it("folds work across task-list updates into one group", () => {
		expect(
			turn([
				assistant("msg_a", [
					tool("read-1", "read"),
					tool("todo-1", "todowrite"),
					tool("read-2", "read"),
					tool("todo-2", "todowrite"),
				]),
				assistant("msg_b", [text("Final answer")]),
			]),
		).toEqual([{ fold: ["activity reading(read-1 read-2)"] }, "text msg_b#0"]);
	});

	it("makes no fold when only hidden parts precede the answer", () => {
		expect(
			turn([
				assistant("msg_a", [tool("todo-1", "todowrite")]),
				assistant("msg_b", [text("Final answer")]),
			]),
		).toEqual(["text msg_b#0"]);
	});

	it("does not reopen the fold after a standalone plan card", () => {
		expect(
			turn(
				[
					assistant("msg_a", [tool("read-1", "read"), tool("write-plan", "write")]),
					assistant("msg_b", [text("Final answer")]),
				],
				{},
				{ hiddenPlanCallIds: new Set(["write-plan"]) },
			),
		).toEqual([{ fold: ["activity reading(read-1)"] }, "tool write-plan", "text msg_b#0"]);
	});

	it("folds the work on both sides of a page into one group and shows the page below the fold", () => {
		expect(
			turn([
				answer("msg_a", [
					tool("read-1", "read"),
					page("page-1"),
					tool("read-2", "read"),
					tool("shell-1", "shell"),
					text("Final answer"),
				]),
			]),
		).toEqual([
			{ fold: ["activity reading(read-1 read-2) terminal(shell-1)"] },
			"hoisted page page-1",
			"text msg_a#4",
		]);
	});

	it("shows the images a folded tool returned below the fold", () => {
		const screenshot = tool("shot-1", "browser_screenshot", {}, "ok", {
			state: {
				status: "completed",
				input: {},
				content: [{ type: "file", uri: "data:image/png;base64,AAAA", mime: "image/png" }],
			},
		});
		expect(
			turn([answer("msg_a", [tool("read-1", "read"), screenshot, text("Final answer")])]),
		).toEqual([
			{ fold: ["activity reading(read-1) mcp:browser(shot-1)"] },
			"hoisted images shot-1",
			"text msg_a#2",
		]);
	});

	it("keeps a failed page call in the fold as its own row", () => {
		expect(
			turn([answer("msg_a", [tool("read-1", "read"), failedPage("page-1"), text("Final answer")])]),
		).toEqual([{ fold: ["activity reading(read-1)", "tool page-1"] }, "text msg_a#2"]);
	});

	it("leaves a page in place when there is no work to fold or it follows the answer", () => {
		expect(turn([answer("msg_a", [page("page-1"), text("Final answer")])])).toEqual([
			"tool page-1",
			"text msg_a#1",
		]);
		expect(
			turn([answer("msg_a", [tool("read-1", "read"), text("Answer"), page("page-1")])]),
		).toEqual([{ fold: ["activity reading(read-1)"] }, "text msg_a#1", "tool page-1"]);
	});

	it("folds delegations without releasing later work from the fold", () => {
		expect(
			turn([
				assistant("msg_a", [subagentTool("subagent-1", "ses_child_1"), tool("read-1", "read")]),
				assistant("msg_b", [text("Final answer")]),
			]),
		).toEqual([{ fold: ["delegation(subagent-1)", "activity reading(read-1)"] }, "text msg_b#0"]);
	});

	it("keeps a sign-in-refused call outside the activity groups and the fold", () => {
		expect(
			turn([
				assistant("msg_a", [
					tool("read-1", "read"),
					tool(
						"conda-1",
						"desktop_environments_conda_envs_create",
						{},
						{
							error: { type: "unknown", message: signInMessage("kilo") },
						},
					),
				]),
				assistant("msg_b", [text("Waiting for you to sign in.")]),
			]),
		).toEqual([{ fold: ["activity reading(read-1)"] }, "tool conda-1", "text msg_b#0"]);
	});

	it("folds the narration too when the turn ends in delegations", () => {
		expect(
			turn([
				assistant("msg_a", [
					tool("read-1", "read"),
					text("Launching subagents"),
					subagentTool("subagent-1", "ses_child_1"),
					subagentTool("subagent-2", "ses_child_2"),
				]),
				idle("msg_i"),
			]),
		).toEqual([
			{ fold: ["activity reading(read-1)", "text msg_a#1", "delegation(subagent-1 subagent-2)"] },
		]);
	});

	it("carries the turn's timing and marks a stopped turn on its fold", () => {
		const prompt = user("msg_u");
		const step = assistant("msg_a", [tool("read-1", "read"), text("Partial")]);
		const [, fold] = rows([prompt, step, idle("msg_i", "interrupted")]);
		expect(fold).toMatchObject({
			type: "TurnWorkFold",
			interrupted: true,
			startedAt: prompt.time.created,
			completedAt: step.time.completed,
		});
	});
});

describe("buildTimelineRows: turns", () => {
	it("divides turns, and starts the oldest loaded steps as a turn of their own", () => {
		expect(
			outline(
				rows([
					assistant("msg_a", [text("Earlier answer")]),
					user("msg_u1", "Next"),
					assistant("msg_b", [text("Answer")]),
				]),
			),
		).toEqual(["text msg_a#0", "divider", "user msg_u1", "text msg_b#0"]);
	});

	it("skips Kilo's own context without breaking a turn", () => {
		const synthetic: SessionMessageInfo = {
			id: "msg_s",
			type: "synthetic",
			text: "note",
			time: { created: 5 },
		};
		expect(
			turn([
				assistant("msg_a", [tool("read-1", "read")]),
				synthetic,
				answer("msg_b", [tool("read-2", "read"), text("Done")]),
			]),
		).toEqual([{ fold: ["activity reading(read-1 read-2)"] }, "text msg_b#1"]);
	});

	it("says why a turn failed", () => {
		expect(
			turn([
				assistant("msg_a", [text("Trying")], { error: { type: "api", message: "Rate limited" } }),
			]),
		).toEqual(["text msg_a#0", "failed: Rate limited"]);
		const failedIdle = { ...idle("msg_i", "failed"), error: { type: "api", message: "Gone" } };
		expect(turn([assistant("msg_a", [text("Trying")]), failedIdle])).toEqual([
			"text msg_a#0",
			"failed: Gone",
		]);
	});

	it("notes a stopped turn that has no fold to say so", () => {
		expect(turn([streamingAssistant("msg_a", [text("Partial")])])).toEqual([
			"text msg_a#0",
			"interrupted",
		]);
		expect(turn([streamingAssistant("msg_a", [text("Partial")])], live)).toEqual(["text msg_a#0"]);
	});

	it("reads only the latest turn ending on tool calls as stopped", () => {
		const outlineOf = outline(
			rows([
				user("msg_u1"),
				assistant("msg_a", [subagentTool("sub-1", "ses_child_1")]),
				user("msg_u2"),
				assistant("msg_b", [tool("read-1", "read")]),
			]),
		);
		expect(outlineOf).toEqual([
			"user msg_u1",
			{ fold: ["delegation(sub-1)"] },
			"divider",
			"user msg_u2",
			{ fold: ["activity reading(read-1)"], interrupted: true },
		]);
	});

	it("shows a compaction where it happened", () => {
		const compaction: SessionMessageInfo = {
			id: "msg_c",
			type: "compaction",
			status: "completed",
			reason: "auto",
			summary: "summary",
			time: { created: 50 },
		};
		expect(
			outline(
				rows([
					user("msg_u"),
					assistant("msg_a", [text("Before")]),
					compaction,
					assistant("msg_b", [text("After")]),
				]),
			),
		).toEqual([
			"user msg_u",
			"text msg_a#0",
			"compaction msg_c completed",
			"divider",
			"text msg_b#0",
		]);
	});

	it("hides a staged revert's boundary and what follows, and messages not shown yet", () => {
		const messages = [
			user("msg_u1", "One"),
			assistant("msg_a", [text("A")]),
			user("msg_u2", "Two"),
			assistant("msg_b", [text("B")]),
			user("msg_u3", "Three"),
		];
		expect(outline(rows(messages, { revertBoundary: "msg_u3" }))).toEqual([
			"user msg_u1",
			"text msg_a#0",
			"divider",
			"user msg_u2",
			"text msg_b#0",
		]);
		expect(outline(rows(messages, { hiddenCount: 2, revertBoundary: "msg_u3" }))).toEqual([
			"user msg_u2",
			"text msg_b#0",
		]);
	});

	it("places pending sends by when they were sent", () => {
		const prompt = user("msg_u1");
		const answer = assistant("msg_a", [text("A")]);
		const outbox: OutboxEntry[] = [
			{
				clientId: "msg_late",
				sessionId: SESSION_ID,
				kind: "prompt",
				createdAt: answer.time.created + 100,
				parts: [],
				status: "pending",
			},
			{
				clientId: "msg_cmp",
				sessionId: SESSION_ID,
				kind: "compaction",
				createdAt: answer.time.created + 200,
				parts: [],
				status: "failed",
			},
		];
		const result = rows([prompt, answer], { outbox });
		expect(outline(result)).toEqual([
			"user msg_u1",
			"text msg_a#0",
			"divider",
			"pending prompt msg_late",
			"compaction msg_cmp failed-to-send",
		]);
		// A prompt is sent with its client id as its message id, so its row and the divider above it
		// keep their keys once admitted: nothing is inserted above the sent prompt.
		const admitted = rows([prompt, answer, user("msg_late")]);
		const keysOf = (shown: readonly TimelineRow[]) =>
			shown
				.filter((row) => row.turnId === "msg_late")
				.filter((row) => row.type === "UserMessage" || row.type === "TurnDivider")
				.map((row) => row.key);
		expect(keysOf(admitted)).toEqual(keysOf(result));
	});
});

describe("buildTimelineRows: v2 facts on rows", () => {
	it("marks running activity only in the live turn", () => {
		const steps = [
			streamingAssistant("msg_a", [
				tool("read-1", "read"),
				runningTool("shell-1", "shell"),
				reasoning("Hmm", false),
			]),
		];
		const liveRows = rows([user("msg_u"), ...steps], live);
		const group = liveRows.find((row) => row.type === "ActivityGroup");
		expect(
			group?.type === "ActivityGroup" &&
				group.segments.map((segment) => [segment.kind, segment.running]),
		).toEqual([
			["reading", false],
			["terminal", true],
			["thinking", true],
		]);
		const stopped = rows([user("msg_u"), ...steps]);
		const settledGroup = stopped.find((row) => row.type === "TurnWorkFold");
		expect(settledGroup?.type === "TurnWorkFold" && settledGroup.children[0]).toMatchObject({
			segments: [{ running: false }, { running: false }, { running: false }],
		});
	});

	it("reads reasoning without its own timing as streaming while it is the step's newest part", () => {
		const untimed = { type: "reasoning" as const, text: "Thinking" };
		const [, group] = rows([user("msg_u"), streamingAssistant("msg_a", [untimed])], live);
		expect(group).toMatchObject({ segments: [{ kind: "thinking", running: true }] });
		const [, after] = rows(
			[user("msg_u"), streamingAssistant("msg_a", [untimed, runningTool("read-1", "read")])],
			live,
		);
		expect(after).toMatchObject({
			segments: [
				{ kind: "thinking", running: false },
				{ kind: "reading", running: true },
			],
		});
	});

	it("settles activity once the turn moves past it to text", () => {
		const [, group, answerRow] = rows(
			[
				user("msg_u"),
				streamingAssistant("msg_a", [
					reasoning("Hmm", false),
					runningTool("read-1", "read"),
					text("Here is what I found"),
				]),
			],
			live,
		);
		expect(group).toMatchObject({
			type: "ActivityGroup",
			segments: [
				{ kind: "thinking", running: false },
				{ kind: "reading", running: false },
			],
		});
		expect(answerRow).toMatchObject({ type: "AssistantText" });
	});

	it("names the calls pending permissions and questions belong to", () => {
		const interactions: SessionInteractions = {
			permissions: {
				pending: {
					per_1: permissionRequest("per_1", {
						source: { type: "tool", messageID: "msg_a", id: "edit-1" },
					}),
				},
				resolved: {},
			},
			questions: {
				pending: {
					frm_1: questionForm("frm_1", {
						metadata: { kind: "question", tool: { id: "ask-1" } } as never,
					}),
				},
				answered: {},
				rejected: {},
			},
		};
		const [, group] = rows(
			[
				user("msg_u"),
				streamingAssistant("msg_a", [
					runningTool("edit-1", "edit"),
					runningTool("ask-1", "question"),
				]),
			],
			{ ...live, interactions },
		);
		expect(group).toMatchObject({
			segments: [
				{ kind: "editing", pendingPermission: true, pendingQuestion: false },
				{ kind: "asking", pendingPermission: false, pendingQuestion: true },
			],
		});
	});

	it("gives a question that names no call to the live turn's last ask", () => {
		const interactions: SessionInteractions = {
			...NO_INTERACTIONS,
			questions: { pending: { frm_1: questionForm("frm_1") }, answered: {}, rejected: {} },
		};
		const [, group] = rows(
			[
				user("msg_u"),
				streamingAssistant("msg_a", [
					tool("ask-1", "question"),
					tool("read-1", "read"),
					runningTool("ask-2", "question"),
				]),
			],
			{ ...live, interactions },
		);
		expect(group).toMatchObject({
			segments: [{ pendingQuestion: false }, { pendingQuestion: false }, { pendingQuestion: true }],
		});
	});

	it("ignores a permission another step's call asked", () => {
		const interactions: SessionInteractions = {
			...NO_INTERACTIONS,
			permissions: {
				pending: {
					per_1: permissionRequest("per_1", {
						source: { type: "tool", messageID: "msg_other", id: "edit-1" },
					}),
				},
				resolved: {},
			},
		};
		const [, group] = rows(
			[user("msg_u"), streamingAssistant("msg_a", [runningTool("edit-1", "edit")])],
			{
				...live,
				interactions,
			},
		);
		expect(group).toMatchObject({ segments: [{ pendingPermission: false }] });
	});

	it("sums a settled edit run's diff stats from the v2 calls", () => {
		const edit = tool("edit-1", "edit", { path: "a.ts", oldString: "a\n", newString: "b\nc\n" });
		const files = tool("edit-2", "edit", { path: "b.ts" }, "ok", {
			state: {
				status: "completed",
				input: { path: "b.ts" },
				content: [{ type: "text", text: "ok" }],
				metadata: { files: [{ file: "b.ts", patch: "@@", additions: 3, deletions: 1 }] } as never,
			},
		});
		const [, group] = rows([user("msg_u"), streamingAssistant("msg_a", [edit, files])], live);
		expect(group).toMatchObject({
			segments: [{ kind: "editing", diffStats: { added: 5, removed: 2 } }],
		});
	});

	it("names each part so a renderer can read it from the store", () => {
		const messages = [
			user("msg_u"),
			streamingAssistant("msg_a", [text("Hello"), tool("read-1", "read")]),
		];
		const built = rows(messages, live);
		const textRow = built.find((row) => row.type === "AssistantText");
		const group = built.find((row) => row.type === "ActivityGroup");
		expect(textRow?.type === "AssistantText" && resolvePart(messages, textRow.ref)).toEqual(
			text("Hello"),
		);
		expect(
			group?.type === "ActivityGroup" && resolvePart(messages, group.segments[0]!.refs[0]!),
		).toMatchObject({
			id: "read-1",
		});
	});
});

describe("buildTimelineRows: row identity", () => {
	it("hands back the previous rows while text streams", () => {
		const prompt = user("msg_u");
		const before = rows(
			[prompt, streamingAssistant("msg_a", [tool("read-1", "read"), text("Hel")])],
			live,
		);
		const after = rows(
			[prompt, streamingAssistant("msg_a", [tool("read-1", "read"), text("Hello wor")])],
			live,
			{
				previous: before,
			},
		);
		expect(after).toBe(before);
	});

	it("hands back the previous rows while a tool call's input streams", () => {
		const prompt = user("msg_u");
		const streaming = (input: string): SessionMessageAssistantTool => ({
			type: "tool",
			id: "edit-1",
			name: "edit",
			state: { status: "streaming", input },
			time: { created: 1 },
		});
		const before = rows([prompt, streamingAssistant("msg_a", [streaming('{"pa')])], live);
		const after = rows([prompt, streamingAssistant("msg_a", [streaming('{"path":"a.ts"')])], live, {
			previous: before,
		});
		expect(after).toBe(before);
	});

	it("rebuilds rows only when a part starts showing", () => {
		const prompt = user("msg_u");
		const before = rows(
			[prompt, streamingAssistant("msg_a", [tool("read-1", "read"), text("")])],
			live,
		);
		expect(outline(before)).toEqual(["user msg_u", "activity reading(read-1)"]);
		const after = rows(
			[prompt, streamingAssistant("msg_a", [tool("read-1", "read"), text("H")])],
			live,
			{
				previous: before,
			},
		);
		expect(after).not.toBe(before);
		expect(after[0]).toBe(before[0]);
		expect(after[1]).toBe(before[1]);
		expect(outline(after)).toEqual(["user msg_u", "activity reading(read-1)", "text msg_a#1"]);
	});

	it("replaces only the row whose tool settled", () => {
		const prompt = user("msg_u");
		const earlier = [user("msg_0"), assistant("msg_z", [text("Old answer")])];
		const before = rows(
			[...earlier, prompt, streamingAssistant("msg_a", [runningTool("read-1", "read")])],
			live,
		);
		const after = rows(
			[...earlier, prompt, streamingAssistant("msg_a", [tool("read-1", "read")])],
			live,
			{
				previous: before,
			},
		);
		expect(after.slice(0, -1)).toEqual(before.slice(0, -1));
		after.slice(0, -1).forEach((row, index) => expect(row).toBe(before[index]));
		expect(after.at(-1)).not.toBe(before.at(-1));
	});

	it("keeps a group's rows when the turn settles into its fold", () => {
		const prompt = user("msg_u");
		const running = rows(
			[
				prompt,
				assistant("msg_a", [tool("read-1", "read")]),
				streamingAssistant("msg_b", [text("Done")]),
			],
			live,
		);
		const settled = rows(
			[prompt, assistant("msg_a", [tool("read-1", "read")]), assistant("msg_b", [text("Done")])],
			{},
			{
				previous: running,
			},
		);
		const fold = settled[1];
		expect(fold?.type === "TurnWorkFold" && fold.children[0]).toBe(running[1]);
		expect(settled[2]).toBe(running[2]);
	});
});

describe("buildTimelineRows: Code Mode scripts", () => {
	const SCRIPT = { code: "await tools.desktop.chat_html_render({ title: 'T', html: '<p/>' })" };
	const echo = (status: string, textValue: string) => ({
		tool: "desktop.notes_echo",
		status,
		input: { text: textValue },
	});
	const script = (
		toolCalls: readonly unknown[],
		output: string | { readonly error: { type: "tool"; message: string } } = "[]",
		metadata: Record<string, unknown> = {},
	): SessionMessageAssistantTool =>
		typeof output === "string"
			? {
					type: "tool",
					id: "call_exec",
					name: "execute",
					executed: false,
					state: {
						status: "completed",
						input: SCRIPT as never,
						content: [{ type: "text", text: output }],
						metadata: { toolCalls, ...metadata } as never,
					},
					time: { created: 1, completed: 2 },
				}
			: {
					type: "tool",
					id: "call_exec",
					name: "execute",
					executed: false,
					state: {
						status: "error",
						input: SCRIPT as never,
						error: output.error,
						metadata: { toolCalls, ...metadata },
					} as never,
					time: { created: 1, completed: 2 },
				};

	const runningScript = (toolCalls: readonly unknown[]): SessionMessageAssistantTool => ({
		type: "tool",
		id: "call_exec",
		name: "execute",
		executed: false,
		state: {
			status: "running",
			input: SCRIPT as never,
			metadata: { toolCalls } as never,
		},
		time: { created: 1 },
	});

	it("shows a script as the tool calls it made, each under its own tool name", () => {
		const messages = [
			user("msg_u"),
			streamingAssistant("msg_s1", [
				script([
					{ tool: "desktop.chat_html_render", status: "completed", input: { title: "T" } },
					echo("completed", "two"),
				]),
			]),
		];
		const built = rows(messages, live);
		const pageRow = built.find((row) => row.type === "StandaloneTool");
		const group = built.find((row) => row.type === "ActivityGroup");
		expect(pageRow?.type === "StandaloneTool" && resolvePart(messages, pageRow.ref)).toMatchObject({
			id: "call_exec#0",
			name: "desktop_chat_html_render",
			state: { status: "completed", input: { title: "T" } },
		});
		expect(
			group?.type === "ActivityGroup" && resolvePart(messages, group.segments[0]!.refs[0]!),
		).toMatchObject({
			id: "call_exec#1",
			name: "desktop_notes_echo",
			state: { status: "completed", input: { text: "two" } },
		});
	});

	it("shows a running script's calls as Kilo reports them, the current one still running", () => {
		const messages = [
			user("msg_u"),
			streamingAssistant("msg_s1", [
				runningScript([echo("completed", "one"), echo("running", "two")]),
			]),
		];
		const built = rows(messages, live);
		const group = built.find((row) => row.type === "ActivityGroup");
		expect(group?.type).toBe("ActivityGroup");
		if (group?.type !== "ActivityGroup") return;
		const refs = group.segments[0]!.refs;
		expect(resolvePart(messages, refs[0]!)).toMatchObject({
			id: "call_exec#0",
			state: { status: "completed" },
		});
		expect(resolvePart(messages, refs[1]!)).toMatchObject({
			id: "call_exec#1",
			state: { status: "running" },
		});
		expect(group.segments[0]!.running).toBe(true);
	});

	it("fails a call with the script's error, and a call the script left running", () => {
		const messages = [
			user("msg_u"),
			streamingAssistant("msg_s1", [
				script([echo("error", "one"), echo("running", "two")], {
					error: { type: "tool", message: "notes_echo failed: offline" },
				}),
			]),
		];
		const built = rows(messages, live);
		const group = built.find((row) => row.type === "ActivityGroup");
		expect(group?.type).toBe("ActivityGroup");
		if (group?.type !== "ActivityGroup") return;
		const refs = group.segments[0]!.refs;
		expect(resolvePart(messages, refs[0]!)).toMatchObject({
			state: { status: "error", error: { message: "notes_echo failed: offline" } },
		});
		expect(resolvePart(messages, refs[1]!)).toMatchObject({
			state: { status: "error" },
		});
	});

	it("names a script's HTTP fetch as Kilo's webfetch", () => {
		const messages = [
			user("msg_u"),
			streamingAssistant("msg_s1", [
				script([{ tool: "fetch", status: "completed", input: { url: "https://x.test" } }]),
			]),
		];
		const built = rows(messages, live);
		const group = built.find((row) => row.type === "ActivityGroup");
		expect(
			group?.type === "ActivityGroup" && resolvePart(messages, group.segments[0]!.refs[0]!),
		).toMatchObject({
			name: "webfetch",
			state: { input: { url: "https://x.test" } },
		});
	});

	it("shows nothing for a script that called no tools, and the script when it failed first", () => {
		const quiet = rows([user("msg_u"), streamingAssistant("msg_s1", [script([])])], live);
		expect(quiet.some((row) => row.type === "ActivityGroup")).toBe(false);

		const failedMessages = [
			user("msg_u"),
			streamingAssistant("msg_s2", [
				script([], { error: { type: "tool", message: "SyntaxError" } }),
			]),
		];
		const failed = rows(failedMessages, live);
		const group = failed.find((row) => row.type === "ActivityGroup");
		expect(
			group?.type === "ActivityGroup" && resolvePart(failedMessages, group.segments[0]!.refs[0]!),
		).toMatchObject({
			name: "execute",
			state: { status: "error", error: { message: "SyntaxError" } },
		});
	});

	it("puts a permission request for the script on the running call it is about", () => {
		const messages = [
			user("msg_u"),
			streamingAssistant("msg_s1", [
				runningScript([
					{ tool: "fetch", status: "completed", input: { url: "https://x.test" } },
					echo("running", "two"),
				]),
			]),
		];
		const interactions: SessionInteractions = {
			permissions: {
				pending: {
					per_1: {
						id: "per_1",
						sessionID: "ses_1",
						action: "desktop_notes_echo",
						resources: [],
						source: { type: "tool", messageID: "msg_s1", id: "call_exec" },
					},
				},
				resolved: {},
			},
			questions: { pending: {}, answered: {}, rejected: {} },
		};
		const built = rows(messages, { ...live, interactions });
		const group = built.find((row) => row.type === "ActivityGroup");
		expect(group).toMatchObject({
			segments: [
				{ kind: "web", pendingPermission: false },
				{ kind: "mcp:desktop", pendingPermission: true },
			],
		});
	});
});
