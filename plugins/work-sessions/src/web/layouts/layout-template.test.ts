import { describe, expect, it, vi } from "vitest";

import {
	createLayout,
	descriptor,
	flattenPanes,
	parseLayoutJson,
	serializeLayout,
	type PaneLayout,
} from "@kilo-desktop/pane-layout";
import {
	EMPTY_WORK_SESSION_PANES,
	type OpenPaneInput,
	type Pane,
	type WorkSessionPanes,
} from "../../contracts";

import { layoutTemplateSchema, type LayoutTemplate } from "../../contracts";
import type { PanesHandle } from "../shared/pane-actions";
import {
	applyLayoutTemplate,
	buildTemplateLayout,
	captureLayoutTemplate,
	planLayoutTemplate,
	type TemplateKinds,
} from "./layout-template";

const AGENT = "kilo.chat/agent";
const CHANGES = "kilo.git/changes";
const TERMINAL = "kilo.terminal/terminal";
const FILE = "kilo.files/file";

const launch = (inSession: boolean, newSession = false) => ({
	metadata: { launch: { inSession, newSession } },
});

const kinds: TemplateKinds = {
	byKey: new Map([
		[AGENT, launch(false, true)],
		[CHANGES, launch(true)],
		[TERMINAL, launch(true)],
		[FILE, launch(false)],
	]),
	layoutKindOf: (kind) => (kind === AGENT ? "agent" : kind === FILE ? "document" : "tool"),
};

const pane = (
	id: string,
	kind: string,
	title = id,
	metadata: Record<string, string> = {},
): Pane => ({
	id,
	kind,
	title,
	metadata,
	ordinal: 1,
});

const session = (panes: Pane[], layout?: PaneLayout, extra: Partial<WorkSessionPanes> = {}) => ({
	...EMPTY_WORK_SESSION_PANES,
	panes,
	activePaneId: layout?.activePaneId ?? panes[0]?.id ?? null,
	layout: layout ? serializeLayout(layout) : null,
	...extra,
});

const coding: LayoutTemplate = {
	version: 2,
	arrangement: "tiles",
	activePaneId: "chat",
	slots: [
		{ id: "chat", kind: AGENT },
		{ id: "changes", kind: CHANGES },
		{ id: "terminal", kind: TERMINAL },
	],
	groups: [
		{ id: "left", tabs: ["chat"], activePaneId: "chat", width: 450, pinned: true },
		{
			id: "top",
			tabs: ["changes"],
			activePaneId: "changes",
			width: 550,
			pinned: false,
			stackId: "right",
			stackWeight: 0.6,
		},
		{
			id: "bottom",
			tabs: ["terminal"],
			activePaneId: "terminal",
			width: 550,
			pinned: false,
			stackId: "right",
			stackWeight: 0.4,
		},
	],
};

/** The panes domain object, held in memory. */
function fakePanes(initial: WorkSessionPanes, options: { singleton?: string } = {}) {
	let state = initial;
	let next = 0;
	const open = vi.fn(async (input: OpenPaneInput) => {
		const existing = state.panes.find((entry) => entry.kind === options.singleton);
		if (existing && input.kind === options.singleton) return existing;
		const opened = pane(`new-${++next}`, input.kind, `Opened ${input.kind}`);
		state = { ...state, panes: [...state.panes, opened] };
		return opened;
	});
	const setLayout = vi.fn(
		async (input: { layout: string; activePaneId?: string | null | undefined }) => {
			state = { ...state, layout: input.layout, activePaneId: input.activePaneId ?? null };
		},
	);
	const setArrangement = vi.fn(async ({ arrangement }: { arrangement: string }) => {
		state = { ...state, arrangement };
	});
	const handle = {
		getState: () => ({ byWorkSession: { s: state } }),
		methods: { open, setLayout, setArrangement },
	} as unknown as PanesHandle;
	return { handle, open, setLayout, setArrangement, state: () => state };
}

describe("capturing a layout template", () => {
	it("captures geometry and kinds, not pane identities, titles or metadata", () => {
		const layout: PaneLayout = {
			...createLayout([
				descriptor({ id: "chat-src", kind: "agent", title: "Private chat" }),
				descriptor({ id: "diff", kind: "tool", title: "Changes" }),
				descriptor({ id: "pty", kind: "tool", title: "Secret command" }),
			]),
			activePaneId: "pty",
			sizes: { "group:chat-src": 450, "group:diff": 550, "group:pty": 550 },
		};
		layout.groups[0] = { ...layout.groups[0]!, pinned: true };
		layout.groups[1] = { ...layout.groups[1]!, stackId: "private-stack", stackWeight: 0.6 };
		layout.groups[2] = { ...layout.groups[2]!, stackId: "private-stack", stackWeight: 0.4 };
		const state = session(
			[
				pane("chat-src", AGENT, "Private chat"),
				pane("diff", CHANGES, "Changes"),
				pane("pty", TERMINAL, "Secret command", { terminalSessionId: "source" }),
			],
			layout,
			{ arrangement: "carousel" },
		);

		const { template, omittedTitles } = captureLayoutTemplate(state, kinds);

		expect(omittedTitles).toEqual([]);
		expect(template.arrangement).toBe("carousel");
		expect(template.activePaneId).toBe("slot-3");
		expect(template.slots.map((slot) => slot.kind)).toEqual([AGENT, CHANGES, TERMINAL]);
		expect(template.groups.map((group) => group.width)).toEqual([450, 550, 550]);
		expect(template.groups.map((group) => group.pinned)).toEqual([true, false, false]);
		expect(template.groups.map((group) => group.stackWeight)).toEqual([undefined, 0.6, 0.4]);
		expect(template.groups[1]?.stackId).toBe(template.groups[2]?.stackId);
		expect(JSON.stringify(template)).not.toMatch(
			/src|private|Private|Secret|pty|terminalSessionId/,
		);
		expect(layoutTemplateSchema.safeParse(template).success).toBe(true);
	});

	it("omits panes it can't recreate and normalizes the stacks and tabs that survive", () => {
		const layout = createLayout([
			descriptor({ id: "doc", kind: "document", title: "secret.ts" }),
			descriptor({ id: "term", kind: "tool", title: "Terminal" }),
			descriptor({ id: "gone", kind: "tool", title: "Old pane" }),
		]);
		layout.groups[0] = { ...layout.groups[0]!, stackId: "s", stackWeight: 0.5 };
		layout.groups[1] = { ...layout.groups[1]!, stackId: "s", stackWeight: 0.5 };
		const state = session(
			[
				pane("doc", FILE, "secret.ts", { path: "/private/project/secret.ts" }),
				pane("term", TERMINAL, "Terminal"),
				pane("gone", "missing.plugin/thing", "Old pane"),
			],
			layout,
		);

		const { template, omittedTitles } = captureLayoutTemplate(state, kinds);

		expect(omittedTitles).toEqual(["secret.ts", "Old pane"]);
		expect(template.slots).toEqual([{ id: "slot-1", kind: TERMINAL }]);
		expect(template.groups[0]?.stackId).toBeUndefined();
		expect(template.groups[0]?.stackWeight).toBeUndefined();
		expect(template.groups[0]?.activePaneId).toBe("slot-1");
		expect(template.activePaneId).toBe("slot-1");
		expect(JSON.stringify(template)).not.toContain("/private/project");
	});

	it("captures panes the canvas hasn't placed yet and leaves out an empty session's active pane", () => {
		const { template } = captureLayoutTemplate(session([pane("t", TERMINAL)]), kinds);
		expect(template.slots).toEqual([{ id: "slot-1", kind: TERMINAL }]);

		const empty = captureLayoutTemplate(EMPTY_WORK_SESSION_PANES, kinds).template;
		expect(empty.slots).toEqual([]);
		expect(empty).not.toHaveProperty("activePaneId");
	});
});

describe("planning a template for a session", () => {
	it("reuses panes of a slot's kind one-to-one, in tab order, and opens the rest", () => {
		const template: LayoutTemplate = {
			version: 2,
			arrangement: "tiles",
			slots: [
				{ id: "one", kind: TERMINAL },
				{ id: "two", kind: TERMINAL },
				{ id: "diff", kind: CHANGES },
			],
			groups: [
				{
					id: "tabs",
					tabs: ["one", "two", "diff"],
					activePaneId: "two",
					width: 600,
					pinned: false,
				},
			],
		};
		const layout = createLayout([
			descriptor({ id: "pty-b", kind: "tool", title: "B" }),
			descriptor({ id: "pty-a", kind: "tool", title: "A" }),
		]);
		const state = session(
			[pane("pty-a", TERMINAL), pane("pty-b", TERMINAL), pane("doc", FILE)],
			layout,
		);

		const plan = planLayoutTemplate(template, state, kinds);

		expect([...plan.reused].map(([slot, reused]) => [slot, reused.id])).toEqual([
			["one", "pty-b"],
			["two", "pty-a"],
		]);
		expect(plan.opens).toEqual([{ slotId: "diff", kind: CHANGES }]);
		expect(plan.unplaced.map((extra) => extra.id)).toEqual(["doc"]);
		expect(plan.skipped).toEqual([]);
	});

	it("skips slots whose kind no plugin here contributes, leaving such panes unplaced", () => {
		const template: LayoutTemplate = {
			...coding,
			slots: [...coding.slots.slice(0, 2), { id: "terminal", kind: "gone.plugin/terminal" }],
		};
		const state = session([pane("old", "gone.plugin/terminal")]);

		const plan = planLayoutTemplate(template, state, kinds);

		expect(plan.skipped).toEqual(["terminal"]);
		expect(plan.opens.map((open) => open.slotId)).toEqual(["chat", "changes"]);
		expect(plan.unplaced.map((extra) => extra.id)).toEqual(["old"]);
	});
});

describe("filling a template's spare slots with closed objects", () => {
	const agents = (count: number): LayoutTemplate => {
		const slots = Array.from({ length: count }, (_, index) => ({ id: `a${index}`, kind: AGENT }));
		return {
			version: 2,
			arrangement: "tiles",
			slots,
			groups: slots.map((slot) => ({
				id: `g-${slot.id}`,
				tabs: [slot.id],
				activePaneId: slot.id,
				width: 400,
				pinned: false,
			})),
		};
	};
	const chat = (id: string) => ({ kind: AGENT, object: { type: "kilo.core/chat" as const, id } });

	it("reuses open panes, then reopens closed objects in order, then opens new panes", () => {
		const state = session([pane("open", AGENT)]);

		const plan = planLayoutTemplate(agents(4), state, kinds, {
			closed: [chat("ses_b"), chat("ses_c")],
		});

		expect(plan.reused.get("a0")?.id).toBe("open");
		expect(plan.opens).toEqual([
			{ slotId: "a1", kind: AGENT, object: { type: "kilo.core/chat", id: "ses_b" } },
			{ slotId: "a2", kind: AGENT, object: { type: "kilo.core/chat", id: "ses_c" } },
			{ slotId: "a3", kind: AGENT },
		]);
	});

	it("only reopens an object in a slot of the kind that opens it", () => {
		const plan = planLayoutTemplate(coding, session([]), kinds, {
			closed: [{ kind: TERMINAL, object: { type: "test/thing" as const, id: "t" } }, chat("ses_a")],
		});

		expect(plan.opens).toEqual([
			{ slotId: "chat", kind: AGENT, object: { type: "kilo.core/chat", id: "ses_a" } },
			{ slotId: "changes", kind: CHANGES },
			{ slotId: "terminal", kind: TERMINAL, object: { type: "test/thing", id: "t" } },
		]);
	});

	it("opens each reopened slot's pane on its object", async () => {
		const panes = fakePanes(EMPTY_WORK_SESSION_PANES);

		await applyLayoutTemplate(panes.handle, "s", agents(2), kinds, { closed: [chat("ses_a")] });

		expect(panes.open.mock.calls.map(([input]) => input)).toEqual([
			{
				workSessionId: "s",
				kind: AGENT,
				object: { type: "kilo.core/chat", id: "ses_a" },
				activate: false,
			},
			{ workSessionId: "s", kind: AGENT, activate: false },
		]);
	});
});

describe("panes a template has no slot for", () => {
	const oneAgent: LayoutTemplate = {
		version: 2,
		arrangement: "tiles",
		slots: [{ id: "a", kind: AGENT }],
		groups: [{ id: "g", tabs: ["a"], activePaneId: "a", width: 400, pinned: false }],
	};
	const threeAgentsAndANote = () =>
		session([pane("p1", AGENT), pane("p2", AGENT), pane("p3", AGENT), pane("doc", FILE)]);

	it("are unplaced, whatever their kind, in tab order", () => {
		const plan = planLayoutTemplate(oneAgent, threeAgentsAndANote(), kinds);

		expect(plan.reused.get("a")?.id).toBe("p1");
		expect(plan.unplaced.map((unplaced) => unplaced.id)).toEqual(["p2", "p3", "doc"]);
	});

	it("are closed, keeping any that refuse in a column at the end", async () => {
		const panes = fakePanes(threeAgentsAndANote());
		const close = vi.fn(async (closing: Pane) => closing.id === "p2");

		await applyLayoutTemplate(panes.handle, "s", oneAgent, kinds, { close });

		expect(close.mock.calls.map(([closing]) => closing.id)).toEqual(["p2", "p3", "doc"]);
		const layout = parseLayoutJson(panes.state().layout)!;
		expect(layout.groups.map((group) => group.tabs.map((tab) => tab.id))).toEqual([
			["p1"],
			["p3", "doc"],
		]);
	});

	it("stay, in a column at the end, when nothing closes them", async () => {
		const panes = fakePanes(threeAgentsAndANote());

		await applyLayoutTemplate(panes.handle, "s", oneAgent, kinds);

		const layout = parseLayoutJson(panes.state().layout)!;
		expect(flattenPanes(layout).map((placed) => placed.id)).toEqual(["p1", "p2", "p3", "doc"]);
	});
});

describe("building a template's layout", () => {
	it("keeps widths, pins, stacks and active panes, and puts extras in a column at the end", () => {
		const bySlot = new Map([
			["chat", pane("a", AGENT, "Chat")],
			["changes", pane("c", CHANGES, "Changes")],
			["terminal", pane("t", TERMINAL, "Terminal")],
		]);

		const layout = buildTemplateLayout(
			coding,
			bySlot,
			[pane("x", FILE, "notes.md")],
			kinds.layoutKindOf,
		);

		expect(layout.groups.map((group) => group.preferredWidth)).toEqual([450, 550, 550, 360]);
		expect(layout.groups.map((group) => group.pinned)).toEqual([true, false, false, false]);
		expect(layout.groups.map((group) => group.stackWeight)).toEqual([
			undefined,
			0.6,
			0.4,
			undefined,
		]);
		expect(layout.groups[1]?.stackId).toBe(layout.groups[2]?.stackId);
		expect(flattenPanes(layout).map((placed) => [placed.id, placed.kind])).toEqual([
			["a", "agent"],
			["c", "tool"],
			["t", "tool"],
			["x", "document"],
		]);
		expect(layout.activePaneId).toBe("a");
		expect(parseLayoutJson(serializeLayout(layout))).not.toBeNull();
	});

	it("drops a stack left with one group and falls back to the first group's active pane", () => {
		const layout = buildTemplateLayout(
			coding,
			new Map([["terminal", pane("t", TERMINAL)]]),
			[],
			kinds.layoutKindOf,
		);

		expect(layout.groups).toHaveLength(1);
		expect(layout.groups[0]).not.toHaveProperty("stackId");
		expect(layout.groups[0]).not.toHaveProperty("stackWeight");
		expect(layout.activePaneId).toBe("t");
	});

	it("rescales the weights of a stack that loses a group", () => {
		const template: LayoutTemplate = {
			...coding,
			slots: [...coding.slots, { id: "extra", kind: TERMINAL }],
			groups: [
				...coding.groups.slice(0, 1),
				{ ...coding.groups[1]!, stackWeight: 0.5 },
				{ ...coding.groups[2]!, stackWeight: 0.25 },
				{
					id: "third",
					tabs: ["extra"],
					activePaneId: "extra",
					width: 550,
					pinned: false,
					stackId: "right",
					stackWeight: 0.25,
				},
			],
		};

		const layout = buildTemplateLayout(
			template,
			new Map([
				["changes", pane("c", CHANGES)],
				["extra", pane("e", TERMINAL)],
			]),
			[],
			kinds.layoutKindOf,
		);

		expect(layout.groups.map((group) => group.stackWeight)).toEqual([0.5 / 0.75, 0.25 / 0.75]);
	});

	it("is empty when no slot has a pane", () => {
		expect(buildTemplateLayout(coding, new Map(), [], kinds.layoutKindOf)).toEqual({
			groups: [],
			activePaneId: "",
			sizes: {},
		});
	});
});

describe("applying a template", () => {
	it("opens missing panes in the background, then saves the layout and arrangement", async () => {
		const panes = fakePanes(session([pane("pty", TERMINAL, "Server")]));

		await applyLayoutTemplate(panes.handle, "s", { ...coding, arrangement: "carousel" }, kinds);

		expect(panes.open.mock.calls.map(([input]) => input)).toEqual([
			{ workSessionId: "s", kind: AGENT, activate: false },
			{ workSessionId: "s", kind: CHANGES, activate: false },
		]);
		const layout = parseLayoutJson(panes.state().layout)!;
		expect(flattenPanes(layout).map((placed) => placed.id)).toEqual(["new-1", "new-2", "pty"]);
		expect(flattenPanes(layout).find((placed) => placed.id === "pty")?.title).toBe("Server");
		expect(panes.state().activePaneId).toBe("new-1");
		expect(panes.setArrangement).toHaveBeenCalledWith({
			workSessionId: "s",
			arrangement: "carousel",
		});
	});

	it("round-trips: a captured template recreates its geometry and re-applies without opening", async () => {
		const source = fakePanes(EMPTY_WORK_SESSION_PANES);
		await applyLayoutTemplate(source.handle, "s", coding, kinds);
		const { template } = captureLayoutTemplate(source.state(), kinds);

		const target = fakePanes(EMPTY_WORK_SESSION_PANES);
		await applyLayoutTemplate(target.handle, "s", template, kinds);
		const restored = parseLayoutJson(target.state().layout)!;
		expect(restored.groups.map((group) => group.preferredWidth)).toEqual([450, 550, 550]);
		expect(restored.groups.map((group) => group.stackWeight)).toEqual([undefined, 0.6, 0.4]);
		expect(restored.groups.map((group) => group.pinned)).toEqual([true, false, false]);

		const layoutBefore = target.state().layout;
		target.open.mockClear();
		await applyLayoutTemplate(target.handle, "s", template, kinds);
		expect(target.open).not.toHaveBeenCalled();
		expect(target.state().layout).toBe(layoutBefore);
	});

	it("fills only the first slot of a singleton kind", async () => {
		const panes = fakePanes(EMPTY_WORK_SESSION_PANES, { singleton: AGENT });
		const template: LayoutTemplate = {
			version: 2,
			arrangement: "tiles",
			slots: [
				{ id: "a", kind: AGENT },
				{ id: "b", kind: AGENT },
			],
			groups: [
				{ id: "g1", tabs: ["a"], activePaneId: "a", width: 400, pinned: false },
				{ id: "g2", tabs: ["b"], activePaneId: "b", width: 400, pinned: false },
			],
		};

		await applyLayoutTemplate(panes.handle, "s", template, kinds);

		expect(panes.open).toHaveBeenCalledTimes(2);
		const layout = parseLayoutJson(panes.state().layout)!;
		expect(flattenPanes(layout).map((placed) => placed.id)).toEqual(["new-1"]);
	});

	it("saves no layout when nothing in the template can be placed", async () => {
		const panes = fakePanes(EMPTY_WORK_SESSION_PANES);

		await applyLayoutTemplate(
			panes.handle,
			"s",
			{ ...coding, slots: coding.slots.map((slot) => ({ ...slot, kind: "gone/x" })) },
			kinds,
		);

		expect(panes.open).not.toHaveBeenCalled();
		expect(panes.setLayout).not.toHaveBeenCalled();
		expect(panes.setArrangement).toHaveBeenCalled();
	});
});

describe("per-arrangement template data hooks", () => {
	const CUSTOM = "test.arrangements/floating";

	const makeFloatingHooks = () => ({
		captureTemplateData(layout: PaneLayout, groupIdMap: ReadonlyMap<string, string>) {
			const raw = layout.arrangementData?.[CUSTOM] as Record<string, number> | undefined;
			if (!raw) return undefined;
			const mapped: Record<string, number> = {};
			for (const [liveId, templateId] of groupIdMap) {
				if (raw[liveId] !== undefined) mapped[templateId] = raw[liveId]!;
			}
			return Object.keys(mapped).length > 0 ? mapped : undefined;
		},
		restoreTemplateData(
			data: unknown,
			layout: PaneLayout,
			groupIdMap: ReadonlyMap<string, string>,
		): PaneLayout {
			const raw = data as Record<string, number>;
			const restored: Record<string, number> = {};
			for (const [templateId, builtId] of groupIdMap) {
				if (raw[templateId] !== undefined) restored[builtId] = raw[templateId]!;
			}
			return {
				...layout,
				arrangementData: { ...layout.arrangementData, [CUSTOM]: restored },
			};
		},
	});

	it("captures and restores arrangementData through hooks, excluding omitted and dropped groups", async () => {
		const arrangements = new Map([[CUSTOM, makeFloatingHooks()]]);
		const liveLayout: PaneLayout = {
			...createLayout([
				descriptor({ id: "doc", kind: "document", title: "notes.md" }),
				descriptor({ id: "chat-src", kind: "agent", title: "Agent" }),
				descriptor({ id: "pty", kind: "tool", title: "Terminal" }),
			]),
			arrangementData: {
				[CUSTOM]: { "group:doc": 10, "group:chat-src": 20, "group:pty": 30 },
			},
		};
		const source = session(
			[pane("doc", FILE, "notes.md"), pane("chat-src", AGENT), pane("pty", TERMINAL)],
			liveLayout,
			{ arrangement: CUSTOM },
		);

		const { template } = captureLayoutTemplate(source, kinds, arrangements);
		expect(template.arrangementData).toEqual({
			[CUSTOM]: { "group-1": 20, "group-2": 30 },
		});
		expect(layoutTemplateSchema.safeParse(template).success).toBe(true);

		// Applying on a fresh session restores arrangementData mapped to the built group IDs.
		const target = fakePanes(EMPTY_WORK_SESSION_PANES);
		await applyLayoutTemplate(target.handle, "s", template, kinds, { arrangements });
		const restored = parseLayoutJson(target.state().layout)!;
		expect(restored.arrangementData).toEqual({
			[CUSTOM]: { "preset:group-1": 20, "preset:group-2": 30 },
		});

		// Applying without the arrangement plugin registered ignores arrangementData cleanly.
		const withoutPlugin = fakePanes(EMPTY_WORK_SESSION_PANES);
		await applyLayoutTemplate(withoutPlugin.handle, "s", template, kinds);
		expect(parseLayoutJson(withoutPlugin.state().layout)?.arrangementData).toBeUndefined();
	});

	it("omits arrangementData when the arrangement hook returns undefined, null, or throws", () => {
		const throwing = new Map([
			[
				CUSTOM,
				{
					captureTemplateData() {
						throw new Error("boom");
					},
				},
			],
		]);
		const nullish = new Map([
			[
				CUSTOM,
				{
					captureTemplateData: () => null,
				},
			],
		]);
		const base = session([pane("t", TERMINAL)], undefined, { arrangement: CUSTOM });
		expect(captureLayoutTemplate(base, kinds, throwing).template).not.toHaveProperty(
			"arrangementData",
		);
		expect(captureLayoutTemplate(base, kinds, nullish).template).not.toHaveProperty(
			"arrangementData",
		);
	});

	it("isolates savedData from in-place mutation and falls back to built layout when restore throws or returns invalid data", () => {
		const savedFrames = { "group-1": { x: 10 } };
		const template: LayoutTemplate = {
			version: 2,
			arrangement: CUSTOM,
			slots: [{ id: "slot-1", kind: TERMINAL }],
			groups: [
				{ id: "group-1", tabs: ["slot-1"], activePaneId: "slot-1", width: 360, pinned: false },
			],
			arrangementData: { [CUSTOM]: savedFrames },
		};
		const bySlot = new Map([["slot-1", pane("t", TERMINAL)]]);

		const mutating = new Map([
			[
				CUSTOM,
				{
					restoreTemplateData(data: unknown, layout: PaneLayout) {
						(data as Record<string, { x: number }>)["group-1"]!.x = 999;
						return { ...layout, arrangementData: { [CUSTOM]: data } };
					},
				},
			],
		]);
		const restored = buildTemplateLayout(template, bySlot, [], kinds.layoutKindOf, mutating);
		expect(restored.arrangementData).toEqual({ [CUSTOM]: { "group-1": { x: 999 } } });
		expect(savedFrames["group-1"]?.x).toBe(10);

		const throwing = new Map([
			[
				CUSTOM,
				{
					restoreTemplateData() {
						throw new Error("bad restore");
					},
				},
			],
		]);
		const afterThrow = buildTemplateLayout(template, bySlot, [], kinds.layoutKindOf, throwing);
		expect(afterThrow.activePaneId).toBe("t");
		expect(afterThrow.arrangementData).toBeUndefined();

		const corrupt = new Map([
			[
				CUSTOM,
				{
					restoreTemplateData(_data: unknown, layout: PaneLayout) {
						return { ...layout, activePaneId: "nonexistent" };
					},
				},
			],
		]);
		const afterCorrupt = buildTemplateLayout(template, bySlot, [], kinds.layoutKindOf, corrupt);
		expect(afterCorrupt.activePaneId).toBe("t");
	});

	it("keeps the fallback layout and pane allow-list safe from restore hooks that mutate the built layout", () => {
		const template: LayoutTemplate = {
			version: 2,
			arrangement: CUSTOM,
			slots: [{ id: "slot-1", kind: TERMINAL }],
			groups: [
				{ id: "group-1", tabs: ["slot-1"], activePaneId: "slot-1", width: 360, pinned: false },
			],
			arrangementData: { [CUSTOM]: { "group-1": { x: 10 } } },
		};
		const bySlot = new Map([["slot-1", pane("t", TERMINAL)]]);

		const mutateThenThrow = new Map([
			[
				CUSTOM,
				{
					restoreTemplateData(_data: unknown, layout: PaneLayout): PaneLayout {
						layout.groups[0]!.id = "mutated";
						layout.activePaneId = "mutated";
						throw new Error("bad restore");
					},
				},
			],
		]);
		const afterThrow = buildTemplateLayout(
			template,
			bySlot,
			[],
			kinds.layoutKindOf,
			mutateThenThrow,
		);
		expect(afterThrow.groups.map((group) => group.id)).toEqual(["preset:group-1"]);
		expect(afterThrow.activePaneId).toBe("t");

		const injectPhantom = new Map([
			[
				CUSTOM,
				{
					restoreTemplateData(_data: unknown, layout: PaneLayout): PaneLayout {
						layout.groups[0]!.tabs.push(
							descriptor({ id: "phantom", kind: "tool", title: "Phantom" }),
						);
						return layout;
					},
				},
			],
		]);
		const afterPhantom = buildTemplateLayout(
			template,
			bySlot,
			[],
			kinds.layoutKindOf,
			injectPhantom,
		);
		expect(flattenPanes(afterPhantom).map((placed) => placed.id)).toEqual(["t"]);
	});

	it("rejects arrangementData whose UTF-8 byte length exceeds 50,000 bytes", () => {
		const template: LayoutTemplate = {
			version: 2,
			arrangement: CUSTOM,
			slots: [{ id: "slot-1", kind: TERMINAL }],
			groups: [
				{ id: "group-1", tabs: ["slot-1"], activePaneId: "slot-1", width: 360, pinned: false },
			],
			// 20,000 3-byte UTF-8 characters = 60,000 bytes (> 50,000) while JS string length is 20,000.
			arrangementData: { [CUSTOM]: "€".repeat(20_000) },
		};
		expect(layoutTemplateSchema.safeParse(template).success).toBe(false);
	});
});
