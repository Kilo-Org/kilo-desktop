import { AppWindowIcon, FocusIcon, TerminalIcon } from "lucide-react";
import { describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";

import { definePlugin } from "@kilo-desktop/kernel";
import { testManifest } from "@kilo-desktop/kernel/testing";
import { useDomainObject } from "@kilo-desktop/kernel/web";
import { flattenPanes, parseLayoutJson } from "@kilo-desktop/pane-layout";
import type { ChatSummary } from "@kilo-desktop/plugin-core/contracts";
import { Tabs } from "@kilo-desktop/ui/components/tabs";

import {
	CHAT_LAYOUTS_FLAG,
	EMPTY_WORK_SESSION_PANES,
	PaneArrangement,
	Panes,
	WorkSessionStarter,
	type LayoutPreset,
	type LayoutTemplate,
	type Pane,
	type PaneArrangementProps,
	type PaneProps,
	type WorkSessionPanes,
	type WorkSessionStarterProps,
} from "../../contracts";
import {
	chat,
	grantDataCollection,
	pane as paneRecord,
	paneKindPlugin,
	renderWorkSessions,
	telemetrySink,
	workSession,
	workspace,
	type GuestPlugin,
} from "../../testing";

const TERMINAL = "test.panes/terminal";
const NOTES = "test.panes/notes";
/** The id the stand-in gives the first work session it creates (after the seeded one). */
const NEW_ID = "wses_2";

const SESSION = workSession("wses_1", { title: "Fix login", workspaceId: "w-app" });
const APP = workspace("w-app", "App");

const twoTerminals: LayoutTemplate = {
	version: 2,
	arrangement: "carousel",
	activePaneId: "two",
	slots: [
		{ id: "one", kind: TERMINAL },
		{ id: "two", kind: TERMINAL },
	],
	groups: [
		{ id: "left", tabs: ["one"], activePaneId: "one", width: 500, pinned: false },
		{ id: "right", tabs: ["two"], activePaneId: "two", width: 420, pinned: false },
	],
};
const coding: LayoutPreset = { id: "coding", name: "Coding", template: twoTerminals };

const pane = (id: string, kind = TERMINAL, title = id): Pane => paneRecord(id, kind, { title });

/** A terminal kind (startable anywhere) and a notes kind that only opens objects. */
const panesPlugin = paneKindPlugin("test.panes", [
	{
		id: "terminal",
		metadata: { title: "Terminal", launch: { newSession: true, inSession: true } },
		component: ({ pane: shown }: PaneProps) => (
			<div data-qa-id={`terminal-${shown.id}`}>{shown.title}</div>
		),
		icon: TerminalIcon,
	},
	{
		id: "notes",
		metadata: { title: "Notes", launch: { newSession: false, inSession: false } },
		component: () => <div>Notes</div>,
	},
]);

/** A chat-showing kind, which chats (`kilo.core/chat`) open in, as kilo.chat's agent pane. */
const AGENT = "test.agents/agent";
const agentsPlugin = paneKindPlugin(
	"test.agents",
	[
		{
			id: "agent",
			metadata: { title: "Agent", launch: { newSession: true, inSession: true } },
			component: ({ pane: shown }: PaneProps) => (
				<div data-qa-id={`agent-${shown.id}`}>{shown.object?.id ?? "new"}</div>
			),
		},
	],
	{
		extensions: {
			"kilo.work-sessions/opener": [
				{ id: "chat", match: { type: "kilo.core/chat" }, pane: "test.agents/agent" },
			],
		},
	},
);

/** Starts a session as kilo.chat's composer does: with an agent pane on its chat, then opened. */
function ChatStarter({ start }: WorkSessionStarterProps) {
	const panes = useDomainObject(Panes);
	const send = async () => {
		const started = await start();
		await panes!.methods.open({
			workSessionId: started.workSessionId,
			kind: AGENT,
			object: { type: "kilo.core/chat", id: "ses_new" },
		});
		await started.open();
	};
	return (
		<button type="button" onClick={() => void send()}>
			Send
		</button>
	);
}

const starterPlugin: GuestPlugin = {
	manifest: testManifest("test.starter", {
		contributes: {
			extensions: {
				"kilo.work-sessions/work-session-starter": [
					{ id: "composer", title: "Composer", paneKind: AGENT },
				],
			},
		},
	}),
	web: definePlugin({
		register(sdk) {
			sdk.extensions.implement(WorkSessionStarter, "composer", ChatStarter);
		},
	}),
};

async function renderLayouts(
	options: {
		panes?: WorkSessionPanes;
		panesBySession?: Record<string, WorkSessionPanes>;
		session?: typeof SESSION;
		extraSessions?: readonly (typeof SESSION)[];
		chats?: ChatSummary[];
		layouts?: { presets: LayoutPreset[]; defaultPresetId: string | null } | null;
		flag?: boolean;
		open?: boolean;
		extraPlugins?: readonly GuestPlugin[];
	} = {},
) {
	const sink = telemetrySink();
	const primary = options.session ?? SESSION;
	const rendered = await renderWorkSessions({
		workSessions: [primary, ...(options.extraSessions ?? [])],
		...(options.chats ? { chats: options.chats } : {}),
		workspaces: [APP],
		activeWorkspaceId: APP.id,
		panes: {
			[primary.id]: options.panes ?? EMPTY_WORK_SESSION_PANES,
			...options.panesBySession,
		},
		...(options.layouts === null
			? { presets: null }
			: {
					presets: options.layouts?.presets ?? [],
					defaultPresetId: options.layouts?.defaultPresetId ?? null,
				}),
		...(options.open === false ? {} : { open: primary.id }),
		flags: { [CHAT_LAYOUTS_FLAG]: options.flag !== false },
		guests: [panesPlugin, agentsPlugin, sink.plugin, ...(options.extraPlugins ?? [])],
		beforeRender: grantDataCollection,
	});
	const panesOf = (workSessionId: string) => rendered.panesState(workSessionId);
	const layoutsState = () => rendered.main.presets().state;
	return { ...rendered, panesOf, layoutsState, sink };
}

function CustomDefaultCanvas({
	dockedLayout,
	activeGroupId,
	renderGroupBody,
}: PaneArrangementProps) {
	return (
		<div data-qa-id="custom-default-canvas" className="flex min-h-0 min-w-0 flex-1 flex-col">
			{dockedLayout.groups.map((group) => (
				<Tabs
					key={group.id}
					value={group.activePaneId}
					className="flex min-h-0 min-w-0 flex-1 flex-col"
				>
					{renderGroupBody(group.id, {
						active: group.id === activeGroupId,
						selectedPaneId: group.activePaneId,
					})}
				</Tabs>
			))}
		</div>
	);
}

const withPanes = (panes: Pane[]): WorkSessionPanes => ({
	...EMPTY_WORK_SESSION_PANES,
	panes,
	activePaneId: panes[0]?.id ?? null,
});

const menu = () => page.getByTestId("chat-layouts-menu");

describe("layout presets menu", () => {
	it("shows saved layouts only while the chat-layouts flag is on, keeping arrangements when panes are open", async () => {
		await renderLayouts({ flag: false, panes: withPanes([pane("a")]) });
		await expect.element(menu()).toBeVisible();
		await menu().click();
		await expect.element(page.getByTestId("chat-pane-arrangement-tiles")).toBeVisible();
		await expect.element(page.getByTestId("chat-pane-arrangement-carousel")).toBeVisible();
		expect(page.getByTestId("chat-layout-save-current").elements()).toHaveLength(0);
		expect(page.getByTestId("chat-layout-manage").elements()).toHaveLength(0);
	});

	it("hides the layout menu on an empty session while the chat-layouts flag is off", async () => {
		await renderLayouts({ flag: false });
		await expect.element(page.getByTestId("session-header-actions")).toBeVisible();
		expect(menu().elements()).toHaveLength(0);
	});

	it("hides saved layouts without the layout presets domain object, keeping arrangements", async () => {
		await renderLayouts({ layouts: null, panes: withPanes([pane("a")]) });
		await expect.element(menu()).toBeVisible();
		await menu().click();
		await expect.element(page.getByTestId("chat-pane-arrangement-tiles")).toBeVisible();
		expect(page.getByTestId("chat-layout-save-current").elements()).toHaveLength(0);
	});

	it("switches explicitly between Tiles and Carousel in the segmented arrangement bar", async () => {
		const { panesOf } = await renderLayouts({
			flag: false,
			panes: withPanes([pane("a")]),
		});
		await expect.element(menu()).toHaveAccessibleName("Layout");
		await expect.element(menu()).toHaveAttribute("data-arrangement", "tiles");

		await menu().click();
		const tilesButton = page.getByTestId("chat-pane-arrangement-tiles");
		const carouselButton = page.getByTestId("chat-pane-arrangement-carousel");
		await expect.element(tilesButton).toHaveAttribute("aria-pressed", "true");
		await expect.element(carouselButton).toHaveAttribute("aria-pressed", "false");

		// Clicking the already-active segment does not unselect it.
		await tilesButton.click();
		await expect.element(tilesButton).toHaveAttribute("aria-pressed", "true");
		expect(panesOf(SESSION.id)?.arrangement).toBe("tiles");

		await carouselButton.click();
		await vi.waitFor(() => expect(panesOf(SESSION.id)?.arrangement).toBe("carousel"));
		await expect.element(menu()).toHaveAttribute("data-arrangement", "carousel");
		await expect.element(page.getByTestId("chat-layouts-menu-content")).not.toBeInTheDocument();

		await menu().click();
		await expect
			.element(page.getByTestId("chat-pane-arrangement-carousel"))
			.toHaveAttribute("aria-pressed", "true");

		await page.getByTestId("chat-pane-arrangement-tiles").click();
		await vi.waitFor(() => expect(panesOf(SESSION.id)?.arrangement).toBe("tiles"));
		await expect.element(menu()).toHaveAttribute("data-arrangement", "tiles");
	});

	it("falls back from the segmented bar to radio menu items when 4 or more arrangements exist", async () => {
		const extraArrangements: GuestPlugin = {
			manifest: testManifest("test.arrangements", {
				requires: { "kilo.work-sessions/pane-arrangement": "optional" },
				contributes: {
					extensions: {
						"kilo.work-sessions/pane-arrangement": [
							{ id: "desktop", title: "Desktop", order: 20 },
							{ id: "focus", title: "Focus", order: 30 },
						],
					},
				},
			}),
			web: definePlugin({
				register(sdk) {
					sdk.extensions.implement(PaneArrangement, "desktop", { icon: AppWindowIcon });
					sdk.extensions.implement(PaneArrangement, "focus", { icon: FocusIcon });
				},
			}),
		};
		const { panesOf } = await renderLayouts({
			flag: false,
			panes: withPanes([pane("a")]),
			extraPlugins: [extraArrangements],
		});

		await menu().click();
		await expect
			.element(page.getByTestId("chat-pane-arrangement-tiles"))
			.toHaveAttribute("role", "menuitemradio");
		await expect
			.element(page.getByTestId("chat-pane-arrangement-tiles"))
			.toHaveAttribute("aria-checked", "true");

		await page.getByTestId("chat-pane-arrangement-test.arrangements/focus").click();
		await vi.waitFor(() =>
			expect(panesOf(SESSION.id)?.arrangement).toBe("test.arrangements/focus"),
		);
		await expect.element(menu()).toHaveAttribute("data-arrangement", "test.arrangements/focus");

		await menu().click();
		await expect
			.element(page.getByTestId("chat-pane-arrangement-test.arrangements/focus"))
			.toHaveAttribute("aria-checked", "true");
	});

	it("falls back to the default arrangement in both menu and canvas when the saved arrangement is unavailable", async () => {
		const { panesOf } = await renderLayouts({
			flag: false,
			panes: { ...withPanes([pane("a")]), arrangement: "gone.plugin/desktop" },
		});

		await expect.element(menu()).toHaveAttribute("data-arrangement", "tiles");
		await expect.element(page.getByTestId("terminal-a")).toBeVisible();
		await menu().click();
		await expect
			.element(page.getByTestId("chat-pane-arrangement-tiles"))
			.toHaveAttribute("aria-pressed", "true");
		// Persisted id stays intact until the user picks a new mode.
		expect(panesOf(SESSION.id)?.arrangement).toBe("gone.plugin/desktop");
	});

	it("agrees between menu and canvas when a contributed non-tiles arrangement is the fallback default", async () => {
		const customDefaultPlugin: GuestPlugin = {
			manifest: testManifest("test.default-arrangement", {
				requires: { "kilo.work-sessions/pane-arrangement": "optional" },
				contributes: {
					extensions: {
						"kilo.work-sessions/pane-arrangement": [
							{ id: "desktop", title: "Desktop", order: -10, isDefault: true },
						],
					},
				},
			}),
			web: definePlugin({
				register(sdk) {
					sdk.extensions.implement(PaneArrangement, "desktop", {
						icon: AppWindowIcon,
						component: CustomDefaultCanvas,
					});
				},
			}),
		};

		await renderLayouts({
			flag: false,
			panes: { ...withPanes([pane("a")]), arrangement: "gone.plugin/missing" },
			extraPlugins: [customDefaultPlugin],
		});

		await expect
			.element(menu())
			.toHaveAttribute("data-arrangement", "test.default-arrangement/desktop");
		await expect.element(page.getByTestId("custom-default-canvas")).toBeVisible();
		await expect.element(page.getByTestId("terminal-a")).toBeVisible();
		await menu().click();
		await expect
			.element(page.getByTestId("chat-pane-arrangement-test.default-arrangement/desktop"))
			.toHaveAttribute("aria-pressed", "true");
	});

	it("resets open layout menu dialogs when switching work sessions", async () => {
		const other = workSession("ws-other", { workspaceId: APP.id, title: "Other" });
		const { window } = await renderLayouts({
			panes: withPanes([pane("a")]),
			extraSessions: [other],
			panesBySession: { [other.id]: withPanes([pane("b")]) },
		});

		await menu().click();
		await page.getByTestId("chat-layout-save-current").click();
		await expect.element(page.getByTestId("chat-layout-name")).toBeVisible();

		await window().methods.openWorkSession({ workSessionId: other.id });
		await expect.element(page.getByTestId("terminal-b")).toBeVisible();
		expect(page.getByTestId("chat-layout-name").elements()).toHaveLength(0);
	});

	it("saves the current panes, disclosing omissions, as the default", async () => {
		const { calls, layoutsState, sink } = await renderLayouts({
			panes: withPanes([pane("a", TERMINAL, "Server"), pane("n", NOTES, "todo.md")]),
		});
		await menu().click();
		await expect.element(page.getByText("No layouts yet")).toBeVisible();
		await page.getByTestId("chat-layout-save-current").click();
		await expect.element(page.getByText(/todo\.md cannot be recreated/)).toBeVisible();
		await expect.element(page.getByTestId("chat-layout-save")).toBeDisabled();
		await page.getByTestId("chat-layout-name").fill("Research");
		await page.getByTestId("chat-layout-default").click();
		await page.getByTestId("chat-layout-save").click();

		await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
		expect(calls.savePreset).toHaveBeenCalledWith(
			expect.objectContaining({ name: "Research", makeDefault: true }),
		);
		expect(layoutsState().presets[0]?.template.slots).toEqual([{ id: "slot-1", kind: TERMINAL }]);
		await vi.waitFor(() =>
			expect(sink.events("layout-preset-saved")).toContainEqual({
				isUpdate: false,
				makeDefault: true,
				paneCount: 1,
			}),
		);
		await menu().click();
		await expect
			.element(
				page.getByTestId(`chat-layout-apply-${layoutsState().presets[0]!.id}`).getByText("Default"),
			)
			.toBeVisible();
	});

	it("applies a preset, reusing the session's pane and opening the rest in the background", async () => {
		const { calls, panesOf, sink } = await renderLayouts({
			panes: withPanes([pane("a", TERMINAL, "Server")]),
			layouts: { presets: [coding], defaultPresetId: null },
		});
		await menu().click();
		await page.getByTestId("chat-layout-apply-coding").click();

		await vi.waitFor(() => expect(panesOf(SESSION.id)?.arrangement).toBe("carousel"));
		expect(calls.openPane).toHaveBeenCalledTimes(1);
		expect(calls.openPane).toHaveBeenCalledWith(
			expect.objectContaining({ kind: TERMINAL, activate: false }),
		);
		const layout = parseLayoutJson(panesOf(SESSION.id)?.layout)!;
		expect(layout.groups.map((group) => group.tabs.map((tab) => tab.id))).toEqual([
			["a"],
			[expect.stringMatching(/^pane_/)],
		]);
		expect(layout.groups.map((group) => group.preferredWidth)).toEqual([500, 420]);
		expect(layout.activePaneId).toBe(flattenPanes(layout)[1]?.id);
		await vi.waitFor(() => expect(sink.events("layout-preset-applied")).toEqual([{}]));
	});

	it("fills spare agent slots with the session's closed chats, newest first, then new agents", async () => {
		const agentSlot = (id: string) => ({ id, kind: AGENT });
		const agents: LayoutPreset = {
			id: "agents",
			name: "Agents",
			template: {
				version: 2,
				arrangement: "tiles",
				slots: ["a", "b", "c", "d"].map(agentSlot),
				groups: ["a", "b", "c", "d"].map((id) => ({
					id: `g-${id}`,
					tabs: [id],
					activePaneId: id,
					width: 400,
					pinned: false,
				})),
			},
		};
		const { calls, panesOf } = await renderLayouts({
			session: { ...SESSION, chatIds: ["ses_open", "ses_old", "ses_new"] },
			chats: [
				chat("ses_open", {}, { updatedAt: 3 }),
				chat("ses_old", {}, { updatedAt: 1 }),
				chat("ses_new", {}, { updatedAt: 2 }),
			],
			panes: withPanes([
				paneRecord("open", AGENT, {
					title: "Agent",
					object: { type: "kilo.core/chat", id: "ses_open" },
				}),
			]),
			layouts: { presets: [agents], defaultPresetId: null },
		});
		await menu().click();
		await page.getByTestId("chat-layout-apply-agents").click();

		await vi.waitFor(() => expect(calls.openPane).toHaveBeenCalledTimes(3));
		expect(calls.openPane.mock.calls.map(([input]) => input.object?.id ?? null)).toEqual([
			"ses_new",
			"ses_old",
			null,
		]);
		await vi.waitFor(() => {
			const layout = parseLayoutJson(panesOf(SESSION.id)?.layout);
			expect(layout && flattenPanes(layout)).toHaveLength(4);
		});
	});

	it("warns before closing every pane the layout has no slot for, then closes them", async () => {
		const oneAgent: LayoutPreset = {
			id: "solo",
			name: "Solo",
			template: {
				version: 2,
				arrangement: "tiles",
				slots: [{ id: "a", kind: AGENT }],
				groups: [{ id: "g", tabs: ["a"], activePaneId: "a", width: 400, pinned: false }],
			},
		};
		const { calls, panesOf } = await renderLayouts({
			panes: withPanes([
				paneRecord("p1", AGENT, { title: "Agent" }),
				paneRecord("p2", AGENT, {
					title: "Agent 2",
					object: { type: "kilo.core/chat", id: "ses_b" },
				}),
				paneRecord("p3", AGENT, { title: "Agent 3" }),
				pane("t", TERMINAL, "Server"),
			]),
			layouts: { presets: [oneAgent], defaultPresetId: null },
		});

		await menu().click();
		await page.getByTestId("chat-layout-apply-solo").click();
		const warning = page.getByRole("alertdialog");
		await expect
			.element(warning.getByText("no place for Agent 2, Agent 3, and Server", { exact: false }))
			.toBeVisible();
		await expect
			.element(warning.getByText("Agent 2 can be reopened later", { exact: false }))
			.toBeVisible();
		await expect
			.element(warning.getByText("Agent 3 and Server can't be reopened", { exact: false }))
			.toBeVisible();
		await page.getByTestId("chat-layout-apply-cancel").click();
		await expect.element(warning).not.toBeInTheDocument();
		expect(calls.closePane).not.toHaveBeenCalled();

		await menu().click();
		await page.getByTestId("chat-layout-apply-solo").click();
		await page.getByTestId("chat-layout-apply-confirm").click();

		await vi.waitFor(() => expect(calls.closePane).toHaveBeenCalledTimes(3));
		expect(calls.closePane.mock.calls.map(([id]) => id)).toEqual(["p2", "p3", "t"]);
		await vi.waitFor(() => {
			const layout = parseLayoutJson(panesOf(SESSION.id)?.layout);
			expect(layout?.groups.map((group) => group.tabs.map((tab) => tab.id))).toEqual([["p1"]]);
		});
	});

	it("manages the default, renames and deletes with confirmation", async () => {
		const { layoutsState, sink } = await renderLayouts({
			panes: withPanes([pane("a")]),
			layouts: {
				presets: [coding, { ...coding, id: "review", name: "Review" }],
				defaultPresetId: null,
			},
		});
		await menu().click();
		await page.getByTestId("chat-layout-manage").click();
		const codingStar = page.getByTestId("chat-layout-set-default-coding");
		await codingStar.click();
		await expect.element(codingStar).toHaveAttribute("aria-pressed", "true");
		await page.getByRole("button", { name: "Clear default layout" }).click();
		await expect.element(codingStar).toHaveAttribute("aria-pressed", "false");
		expect(layoutsState().defaultPresetId).toBeNull();
		await vi.waitFor(() =>
			expect(sink.events("layout-preset-default-changed")).toEqual([
				{ cleared: false },
				{ cleared: true },
			]),
		);

		await page.getByRole("button", { name: "Rename Coding" }).click();
		await page.getByTestId("chat-layout-name").fill("Focus");
		await page.getByRole("button", { name: "Save name" }).click();
		await expect.element(page.getByRole("button", { name: "Rename Focus" })).toBeVisible();
		await page.getByRole("button", { name: "Rename Focus" }).click();
		await page.getByTestId("chat-layout-name").fill("Discarded");
		await userEvent.keyboard("{Escape}");
		await expect.element(page.getByRole("button", { name: "Rename Focus" })).toBeVisible();

		await page.getByRole("button", { name: "Delete Review", exact: true }).click();
		await expect.element(page.getByRole("alertdialog")).toBeVisible();
		await page.getByRole("button", { name: "Cancel" }).click();
		await page.getByRole("button", { name: "Delete Review", exact: true }).click();
		await page.getByTestId("chat-layout-delete-confirm").click();
		await expect.element(page.getByRole("button", { name: "Rename Focus" })).toBeVisible();
		await vi.waitFor(() =>
			expect(layoutsState().presets.map((preset) => preset.id)).toEqual(["coding"]),
		);
		await vi.waitFor(() => expect(sink.events("layout-preset-removed")).toEqual([{}]));
		await page.getByTestId("chat-layout-manage-close").click();
		await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
	});

	it("keeps the manage dialog steady while the default changes", async () => {
		await renderLayouts({
			panes: withPanes([pane("a")]),
			layouts: { presets: [coding], defaultPresetId: null },
		});
		await menu().click();
		await page.getByTestId("chat-layout-manage").click();
		const star = page.getByTestId("chat-layout-set-default-coding");
		await expect.element(star).toBeVisible();

		const dialog = page.getByRole("dialog").element() as HTMLElement;
		const initialHeight = dialog.offsetHeight;
		const heights = new Set<number>();
		const disabledCounts = new Set<number>();
		const observer = new MutationObserver(() => {
			heights.add(dialog.offsetHeight);
			disabledCounts.add(dialog.querySelectorAll(":disabled").length);
		});
		observer.observe(dialog, {
			attributes: true,
			characterData: true,
			childList: true,
			subtree: true,
		});

		await star.click();
		await expect.element(star).toHaveAttribute("aria-pressed", "true");
		await star.click();
		await expect.element(star).toHaveAttribute("aria-pressed", "false");
		observer.disconnect();

		expect([...heights]).toEqual([initialHeight]);
		expect([...disabledCounts]).toEqual([0]);
	});

	it("updates a preset from the current panes, keeping the default", async () => {
		const { calls, layoutsState, sink } = await renderLayouts({
			panes: withPanes([pane("a")]),
			layouts: { presets: [coding], defaultPresetId: "coding" },
		});
		await menu().click();
		await page.getByTestId("chat-layout-manage").click();
		await page.getByRole("button", { name: "Update Coding from current layout" }).click();
		await expect.element(page.getByRole("dialog", { name: "Update Coding" })).toBeVisible();
		await page.getByRole("button", { name: "Update layout", exact: true }).click();

		await vi.waitFor(() =>
			expect(layoutsState().presets[0]?.template.slots).toEqual([{ id: "slot-1", kind: TERMINAL }]),
		);
		expect(calls.savePreset.mock.lastCall?.[0]).toMatchObject({ makeDefault: undefined });
		expect(layoutsState().defaultPresetId).toBe("coding");
		await vi.waitFor(() =>
			expect(sink.events("layout-preset-saved")).toEqual([
				{ isUpdate: true, makeDefault: false, paneCount: 1 },
			]),
		);
	});

	it("keeps a failed save editable, then saves on retry", async () => {
		const { calls, main, sink } = await renderLayouts({ panes: withPanes([pane("a")]) });
		main.failNextWith("You can save up to 100 layouts.");
		await menu().click();
		await page.getByTestId("chat-layout-save-current").click();
		await page.getByTestId("chat-layout-name").fill("Coding");
		await page.getByTestId("chat-layout-save").click();

		await expect
			.element(page.getByRole("dialog").getByText("You can save up to 100 layouts."))
			.toBeVisible();
		await expect.element(page.getByTestId("chat-layout-name")).toHaveValue("Coding");
		await page.getByTestId("chat-layout-save").click();
		await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
		expect(calls.savePreset).toHaveBeenCalledTimes(2);
		await vi.waitFor(() => expect(sink.events("layout-preset-saved")).toHaveLength(1));
	});

	it("won't save a session with nothing to recreate, and says so", async () => {
		await renderLayouts({ panes: withPanes([pane("n", NOTES, "todo.md")]) });
		await menu().click();
		await page.getByTestId("chat-layout-save-current").click();

		await expect
			.element(page.getByText("No reusable panes to save. Open a pane with + first."))
			.toBeVisible();
		await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
	});
});

describe("default layout", () => {
	it("is applied to a work session the New Session page starts empty, untracked as it isn't a person's choice", async () => {
		const { run, window, calls, panesOf, sink } = await renderLayouts({
			open: false,
			layouts: { presets: [coding], defaultPresetId: "coding" },
		});
		await expect.element(page.getByTestId("workbench-launcher")).toBeVisible();
		await run("new-empty-work-session");

		await vi.waitFor(() => expect(window().getState().activeWorkSessionId).toBe(NEW_ID));
		await vi.waitFor(() => expect(panesOf(NEW_ID)?.arrangement).toBe("carousel"));
		expect(calls.openPane).toHaveBeenCalledTimes(2);
		expect(flattenPanes(parseLayoutJson(panesOf(NEW_ID)?.layout)!)).toHaveLength(2);
		expect(sink.events("layout-preset-applied")).toEqual([]);
	});

	it("is applied around the chat of a session started with a message, which stays the active pane", async () => {
		const agentAndTerminal: LayoutPreset = {
			id: "coding",
			name: "Coding",
			template: {
				version: 2,
				arrangement: "carousel",
				activePaneId: "shell",
				slots: [
					{ id: "shell", kind: TERMINAL },
					{ id: "chat", kind: AGENT },
				],
				groups: [
					{
						id: "only",
						tabs: ["shell", "chat"],
						activePaneId: "shell",
						width: 500,
						pinned: false,
					},
				],
			},
		};
		const { window, panesOf } = await renderLayouts({
			open: false,
			layouts: { presets: [agentAndTerminal], defaultPresetId: "coding" },
			extraPlugins: [starterPlugin],
		});
		await page.getByRole("button", { name: "Send", exact: true }).click();

		await vi.waitFor(() => expect(window().getState().activeWorkSessionId).toBe(NEW_ID));
		const { panes, layout, arrangement, activePaneId } = panesOf(NEW_ID);
		expect(arrangement).toBe("carousel");
		expect(panes.map(({ kind }) => kind)).toEqual([AGENT, TERMINAL]);
		const [chatPane, terminalPane] = panes;
		expect(chatPane!.object?.id).toBe("ses_new");
		expect(activePaneId).toBe(chatPane!.id);
		const { groups } = parseLayoutJson(layout)!;
		expect(groups.map((group) => group.tabs.map((tab) => tab.id))).toEqual([
			[terminalPane!.id, chatPane!.id],
		]);
		await expect.element(page.getByTestId(`agent-${chatPane!.id}`)).toBeVisible();
	});

	it("keeps the chat of a session started with a message when it has no slot for one", async () => {
		const { window, panesOf } = await renderLayouts({
			open: false,
			layouts: { presets: [coding], defaultPresetId: "coding" },
			extraPlugins: [starterPlugin],
		});
		await page.getByRole("button", { name: "Send", exact: true }).click();

		await vi.waitFor(() => expect(window().getState().activeWorkSessionId).toBe(NEW_ID));
		const { panes, activePaneId } = panesOf(NEW_ID);
		expect(panes.map(({ kind }) => kind)).toEqual([AGENT, TERMINAL, TERMINAL]);
		expect(activePaneId).toBe(panes[0]!.id);
		await expect.element(page.getByTestId(`agent-${panes[0]!.id}`)).toBeVisible();
	});

	it("still opens a session started with a message when the layout can't be applied", async () => {
		const { main, window, panesOf } = await renderLayouts({
			open: false,
			layouts: { presets: [coding], defaultPresetId: "coding" },
			extraPlugins: [starterPlugin],
		});
		main.calls.openPane.mockImplementation((input) => {
			if (input.kind === TERMINAL) throw new Error("Disk full");
		});
		await page.getByRole("button", { name: "Send", exact: true }).click();

		await vi.waitFor(() => expect(window().getState().activeWorkSessionId).toBe(NEW_ID));
		await expect.element(page.getByText("Could not apply the default layout")).toBeVisible();
		expect(panesOf(NEW_ID).panes.map(({ kind }) => kind)).toEqual([AGENT]);
	});

	it("is not applied to a session that is only opened again", async () => {
		const { window, calls } = await renderLayouts({
			open: false,
			layouts: { presets: [coding], defaultPresetId: "coding" },
		});
		await window().methods.openWorkSession({ workSessionId: SESSION.id });

		await expect.element(page.getByTestId("session-empty")).toBeVisible();
		expect(calls.openPane).not.toHaveBeenCalled();
	});

	it("is not applied to a session started with a pane", async () => {
		const { calls, panesOf } = await renderLayouts({
			open: false,
			layouts: { presets: [coding], defaultPresetId: "coding" },
		});
		await page.getByTestId(`launcher-pane-${TERMINAL}`).click();

		await expect.element(page.getByTestId(/^terminal-pane_/)).toBeVisible();
		expect(calls.openPane).toHaveBeenCalledTimes(1);
		expect(panesOf(NEW_ID)?.arrangement).toBe("tiles");
	});

	it("is not applied while the flag is off", async () => {
		const { run, window, calls } = await renderLayouts({
			open: false,
			flag: false,
			layouts: { presets: [coding], defaultPresetId: "coding" },
		});
		await expect.element(page.getByTestId("workbench-launcher")).toBeVisible();
		await run("new-empty-work-session");

		await vi.waitFor(() => expect(window().getState().activeWorkSessionId).toBe(NEW_ID));
		await expect.element(page.getByTestId("session-empty")).toBeVisible();
		expect(calls.openPane).not.toHaveBeenCalled();
	});
});
