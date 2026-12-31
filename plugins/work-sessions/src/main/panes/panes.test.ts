import { describe, expect, it, vi } from "vitest";

import {
	KernelDataCollection,
	KernelTelemetrySink,
	type TelemetryEnvelope,
} from "@kilo-desktop/kernel";
import { testPlugin } from "@kilo-desktop/kernel/testing";
import {
	createLayout,
	parseLayoutJson,
	serializeLayout,
	setActivePane,
} from "@kilo-desktop/pane-layout";

import { bootWorkSessions, storageWithWorkspaces, type MemoryStorage } from "../test-boot";
import { globToRegExp } from "../../contracts/model/openers";
import { paneTypeOf } from "./index";

/** A plugin with pane kinds and openers, declared in its manifest only. */
const contributor = testPlugin("test.panes", {
	manifest: {
		contributes: {
			extensions: {
				"kilo.work-sessions/pane-kind": [
					{ id: "terminal", title: "Terminal" },
					{ id: "changes", title: "Changes", singleton: true },
					{ id: "editor", title: "Editor" },
				],
				"kilo.work-sessions/opener": [
					{
						id: "files",
						match: { type: "test.panes/file" },
						pane: "test.panes/terminal",
						priority: -100,
					},
					{
						id: "notebooks",
						match: { type: "test.panes/file", pattern: "*.ipynb" },
						pane: "test.panes/editor",
					},
				],
			},
		},
	},
});

async function boot(storage: MemoryStorage = storageWithWorkspaces()) {
	const booted = await bootWorkSessions({ storage, plugins: [contributor] });
	const workSession = await booted.workSessions.methods.create({});
	const of = (workSessionId = workSession.id) => booted.panesOf(workSessionId);
	return { ...booted, workSession, of };
}

describe("panes", () => {
	it("places a pane opened as a tab in the active pane's group; other panes stay for the canvas", async () => {
		const { panes, workSession, of } = await boot();
		const target = { workSessionId: workSession.id };
		const a = await panes.methods.open({ ...target, kind: "test.panes/terminal" });
		const b = await panes.methods.open({ ...target, kind: "test.panes/terminal" });
		const saved = setActivePane(
			createLayout([
				{ id: a.id, kind: "tool", title: "a" },
				{ id: b.id, kind: "tool", title: "b" },
			]),
			a.id,
		);
		await panes.methods.setLayout({
			...target,
			layout: serializeLayout(saved),
			activePaneId: a.id,
		});

		const tab = await panes.methods.open({
			...target,
			kind: "test.panes/editor",
			placement: "tab",
		});
		const tabs = () =>
			parseLayoutJson(of()?.layout)?.groups.map((group) => group.tabs.map((t) => t.id));
		expect(tabs()).toEqual([[a.id, tab.id], [b.id]]);
		expect(parseLayoutJson(of()?.layout)?.activePaneId).toBe(tab.id);

		await panes.methods.open({ ...target, kind: "test.panes/terminal" });
		expect(tabs()).toEqual([[a.id, tab.id], [b.id]]);
	});

	it("places a tab in the group it names, in the same write that adds the pane", async () => {
		const { panes, workSession, of } = await boot();
		const target = { workSessionId: workSession.id };
		const a = await panes.methods.open({ ...target, kind: "test.panes/terminal" });
		const b = await panes.methods.open({ ...target, kind: "test.panes/terminal" });
		const saved = setActivePane(
			createLayout([
				{ id: a.id, kind: "tool", title: "a" },
				{ id: b.id, kind: "tool", title: "b" },
			]),
			a.id,
		);
		await panes.methods.setLayout({
			...target,
			layout: serializeLayout(saved),
			activePaneId: a.id,
		});
		const groupOfB = saved.groups.find((group) => group.tabs.some((t) => t.id === b.id))!;
		const tabsOf = (layout: string | null | undefined) =>
			parseLayoutJson(layout)?.groups.map((group) => group.tabs.map((t) => t.id));
		const writes: Array<string[][] | undefined> = [];
		const stop = panes.subscribe((state) => {
			writes.push(tabsOf(state.byWorkSession[workSession.id]?.layout));
		});

		const tab = await panes.methods.open({
			...target,
			kind: "test.panes/editor",
			placement: "tab",
			groupId: groupOfB.id,
		});
		stop();

		expect(writes).toEqual([[[a.id], [b.id, tab.id]]]);
		expect(parseLayoutJson(of()?.layout)?.activePaneId).toBe(tab.id);
	});

	it("opens panes numbered per kind, activating each", async () => {
		const { panes, workSession, of } = await boot();
		const opened: string[] = [];
		panes.on("opened", ({ pane }) => opened.push(pane.id));

		await panes.methods.open({ workSessionId: workSession.id, kind: "test.panes/terminal" });
		const second = await panes.methods.open({
			workSessionId: workSession.id,
			kind: "test.panes/terminal",
		});
		await panes.methods.open({
			workSessionId: workSession.id,
			kind: "test.panes/editor",
			title: "notes.md",
			metadata: { path: "notes.md" },
			activate: false,
		});

		expect(of()?.panes.map(({ title, ordinal }) => [title, ordinal])).toEqual([
			["Terminal", 1],
			["Terminal 2", 2],
			["notes.md", 1],
		]);
		expect(of()?.activePaneId).toBe(second.id);
		expect(of()?.arrangement).toBe("tiles");
		expect(opened).toEqual(["pane_1", "pane_2", "pane_3"]);
	});

	it("names a pane of a kind nobody declares plainly", async () => {
		const { panes, workSession } = await boot();

		await expect(
			panes.methods.open({ workSessionId: workSession.id, kind: "gone.plugin/thing" }),
		).resolves.toMatchObject({ title: "Pane" });
	});

	it("looks panes up by <workSessionId>/<paneId>", async () => {
		const { panes, workSession } = await boot();
		const pane = await panes.methods.open({
			workSessionId: workSession.id,
			kind: "test.panes/terminal",
		});

		expect(panes.lookup(`${workSession.id}/${pane.id}`)).toEqual(pane);
	});

	it("shows a singleton kind's existing pane instead of opening another", async () => {
		const { panes, workSession, of } = await boot();

		const first = await panes.methods.open({
			workSessionId: workSession.id,
			kind: "test.panes/changes",
		});
		await panes.methods.open({ workSessionId: workSession.id, kind: "test.panes/terminal" });
		const again = await panes.methods.open({
			workSessionId: workSession.id,
			kind: "test.panes/changes",
		});

		expect(again.id).toBe(first.id);
		expect(of()?.panes).toHaveLength(2);
		expect(of()?.activePaneId).toBe(first.id);
	});

	it("reuses a named pane of the same kind, and refuses one of another kind", async () => {
		const { panes, workSession, of } = await boot();
		await panes.methods.open({
			workSessionId: workSession.id,
			kind: "test.panes/editor",
			paneId: "doc",
		});

		const updated = await panes.methods.open({
			workSessionId: workSession.id,
			kind: "test.panes/editor",
			paneId: "doc",
			title: "Renamed",
		});

		expect(updated).toMatchObject({ id: "doc", title: "Renamed" });
		expect(of()?.panes).toHaveLength(1);
		await expect(
			panes.methods.open({
				workSessionId: workSession.id,
				kind: "test.panes/terminal",
				paneId: "doc",
			}),
		).rejects.toMatchObject({ code: "VALIDATION" });
	});

	it("updates, activates and closes panes, moving activity to a neighbour", async () => {
		const { panes, workSession, of } = await boot();
		const target = { workSessionId: workSession.id };
		const a = await panes.methods.open({ ...target, kind: "test.panes/terminal" });
		const b = await panes.methods.open({ ...target, kind: "test.panes/terminal" });
		const closed: string[] = [];
		panes.on("closed", ({ pane }) => closed.push(pane.id));

		await panes.methods.update({ ...target, paneId: a.id, title: "Server", iconKey: "py" });
		await panes.methods.activate({ ...target, paneId: a.id });
		expect(of()?.panes[0]).toMatchObject({ title: "Server", iconKey: "py" });
		expect(of()?.activePaneId).toBe(a.id);

		await expect(panes.methods.close({ ...target, paneId: a.id })).resolves.toEqual({
			closed: true,
		});
		expect(of()?.activePaneId).toBe(b.id);
		await expect(panes.methods.close({ ...target, paneId: "gone" })).resolves.toEqual({
			closed: false,
		});
		expect(closed).toEqual([a.id]);
		await expect(panes.methods.activate({ ...target, paneId: "gone" })).rejects.toMatchObject({
			code: "NOT_FOUND",
		});
	});

	it("sets and clears a pane's status and object", async () => {
		const { panes, workSession } = await boot();
		const target = { workSessionId: workSession.id };
		const pane = await panes.methods.open({
			...target,
			kind: "test.panes/editor",
			object: { type: "test.panes/file", id: "/a.ts" },
		});
		expect(pane.object).toEqual({ type: "test.panes/file", id: "/a.ts" });

		await expect(
			panes.methods.update({ ...target, paneId: pane.id, status: "attention" }),
		).resolves.toMatchObject({
			status: "attention",
			object: { type: "test.panes/file", id: "/a.ts" },
		});
		const cleared = await panes.methods.update({
			...target,
			paneId: pane.id,
			status: null,
			object: null,
		});

		expect(cleared.status).toBeUndefined();
		expect(cleared.object).toBeUndefined();
	});

	it("saves the canvas's layout and arrangement, and keeps them across restarts", async () => {
		const { panes, workSession, storage } = await boot();
		const target = { workSessionId: workSession.id };
		const pane = await panes.methods.open({ ...target, kind: "test.panes/terminal" });

		await panes.methods.setLayout({ ...target, layout: '{"groups":[]}', activePaneId: pane.id });
		await panes.methods.setLayout({ ...target, layout: '{"groups":[1]}', activePaneId: "gone" });
		await panes.methods.setArrangement({ ...target, arrangement: "carousel" });

		const restarted = await boot(storage);
		expect(restarted.panesOf(workSession.id)).toMatchObject({
			layout: '{"groups":[1]}',
			activePaneId: pane.id,
			arrangement: "carousel",
		});
	});

	it("prunes closed panes from the persisted layout and clears it when the last pane closes", async () => {
		const { panes, workSession, of } = await boot();
		const target = { workSessionId: workSession.id };
		const first = await panes.methods.open({ ...target, kind: "test.panes/terminal" });
		const second = await panes.methods.open({ ...target, kind: "test.panes/editor" });
		const layout = createLayout([
			{ id: first.id, kind: "tool", title: first.title },
			{ id: second.id, kind: "document", title: second.title },
		]);
		await panes.methods.setLayout({ ...target, layout: serializeLayout(layout) });

		await panes.methods.close({ ...target, paneId: first.id });
		const afterFirstClose = parseLayoutJson(of()?.layout);
		expect(afterFirstClose?.groups.flatMap((group) => group.tabs.map((tab) => tab.id))).toEqual([
			second.id,
		]);

		await panes.methods.close({ ...target, paneId: second.id });
		expect(of()?.panes).toEqual([]);
		expect(of()?.layout).toBeNull();
	});

	it("drops stale pane references in setLayout and refuses to create a record for an unopened session", async () => {
		const { panes, workSession, of } = await boot();
		const target = { workSessionId: workSession.id };
		const staleOnly = createLayout([{ id: "pane_gone", kind: "agent", title: "Gone" }]);

		await panes.methods.setLayout({ ...target, layout: serializeLayout(staleOnly) });
		expect(of()).toBeUndefined();

		const live = await panes.methods.open({ ...target, kind: "test.panes/terminal" });
		const mixed = createLayout([
			{ id: "pane_gone", kind: "agent", title: "Gone" },
			{ id: live.id, kind: "tool", title: live.title },
		]);
		await panes.methods.setLayout({ ...target, layout: serializeLayout(mixed) });
		const pruned = parseLayoutJson(of()?.layout);
		expect(pruned?.groups.flatMap((group) => group.tabs.map((tab) => tab.id))).toEqual([live.id]);

		await panes.methods.close({ ...target, paneId: live.id });
		await panes.methods.setLayout({ ...target, layout: serializeLayout(staleOnly) });
		expect(of()?.layout).toBeNull();
	});

	it("prunes stale layout references when loading persisted panes", async () => {
		const storage = storageWithWorkspaces();
		const livePane = {
			id: "pane_live",
			kind: "test.panes/terminal",
			title: "Terminal",
			metadata: {},
			ordinal: 1,
		};
		const mixedLayout = serializeLayout(
			createLayout([
				{ id: "pane_stale", kind: "agent", title: "Stale" },
				{ id: livePane.id, kind: "tool", title: livePane.title },
			]),
		);
		const emptiedLayout = serializeLayout(
			createLayout([{ id: "pane_stale", kind: "agent", title: "Stale" }]),
		);
		storage.saved.set("panes", {
			byWorkSession: {
				wses_mixed: {
					panes: [livePane],
					activePaneId: livePane.id,
					layout: mixedLayout,
					arrangement: "tiles",
				},
				wses_emptied: {
					panes: [],
					activePaneId: null,
					layout: emptiedLayout,
					arrangement: "tiles",
				},
			},
		});

		const { of } = await boot(storage);

		expect(
			parseLayoutJson(of("wses_mixed")?.layout)?.groups.flatMap((group) =>
				group.tabs.map((tab) => tab.id),
			),
		).toEqual([livePane.id]);
		expect(of("wses_emptied")?.layout).toBeNull();
	});

	it("leaves non-PaneLayout and invalid-arrangement raw disk layouts intact when loading or mutating other sessions", async () => {
		const storage = storageWithWorkspaces();
		const staleLayout = serializeLayout(
			createLayout([{ id: "pane_stale", kind: "agent", title: "Stale" }]),
		);
		const emptyCustomDesktop = {
			panes: [],
			activePaneId: null,
			layout: '{"desktopVersion":2}',
			arrangement: "anaconda.work-session-desktop/desktop",
		};
		const staleCustomArrangement = {
			panes: [],
			activePaneId: null,
			layout: staleLayout,
			arrangement: "anaconda.work-session-desktop/desktop",
		};
		const staleInvalidArrangement = {
			panes: [],
			activePaneId: null,
			layout: staleLayout,
			arrangement: "",
		};
		storage.saved.set("panes", {
			byWorkSession: {
				wses_empty_custom: emptyCustomDesktop,
				wses_stale_custom: staleCustomArrangement,
				wses_stale_invalid: staleInvalidArrangement,
			},
		});

		const { panes, workSession, of } = await boot(storage);

		expect(of("wses_empty_custom")?.layout).toBe('{"desktopVersion":2}');
		expect(of("wses_stale_custom")?.layout).toBeNull();
		expect(of("wses_stale_invalid")?.layout).toBeNull();

		await panes.methods.open({ workSessionId: workSession.id, kind: "test.panes/terminal" });
		const persisted = storage.saved.get("panes") as { byWorkSession: Record<string, unknown> };
		expect(persisted.byWorkSession.wses_empty_custom).toEqual(emptyCustomDesktop);
		expect(persisted.byWorkSession.wses_stale_custom).toEqual({
			...staleCustomArrangement,
			layout: null,
		});
		expect(persisted.byWorkSession.wses_stale_invalid).toEqual(staleInvalidArrangement);
	});

	it("opens objects in the highest-priority matching opener's pane, reusing the object's pane", async () => {
		const { panes, workSession, of } = await boot();
		const open = (ref: { type: string; id: string }) =>
			panes.methods.openObject({
				workSessionId: workSession.id,
				ref: ref as { type: `${string}/${string}`; id: string },
			});

		const notebook = await open({ type: "test.panes/file", id: "src/Analysis.IPYNB" });
		const again = await open({ type: "test.panes/file", id: "src/Analysis.IPYNB" });
		const text = await open({ type: "test.panes/file", id: "README.md" });
		const nothing = await open({ type: "test.panes/url", id: "https://example.com" });

		expect(notebook).toMatchObject({
			kind: "test.panes/editor",
			object: { type: "test.panes/file", id: "src/Analysis.IPYNB" },
			metadata: {},
		});
		expect(again?.id).toBe(notebook?.id);
		expect(text?.kind).toBe("test.panes/terminal");
		expect(nothing).toBeNull();
		expect(of()?.panes).toHaveLength(2);
	});

	it("opens an object in the background when asked", async () => {
		const { panes, workSession, of } = await boot();
		const first = await panes.methods.open({
			workSessionId: workSession.id,
			kind: "test.panes/terminal",
		});

		await panes.methods.openObject({
			workSessionId: workSession.id,
			ref: { type: "test.panes/file", id: "a.ipynb" },
			activate: false,
		});

		expect(of()?.activePaneId).toBe(first.id);
	});

	it("drops a deleted work session's panes", async () => {
		const { workSessions, panes, workSession, of } = await boot();
		await panes.methods.open({ workSessionId: workSession.id, kind: "test.panes/terminal" });

		await workSessions.methods.remove({ id: workSession.id });

		expect(of()).toBeUndefined();
	});

	it("preserves custom arrangements and extra fields on disk across mutations, and falls back invalid arrangements to tiles", async () => {
		const storage = storageWithWorkspaces();
		const desktopPane = {
			id: "pane_desktop_1",
			kind: "test.panes/terminal",
			title: "Terminal",
			metadata: {},
			ordinal: 1,
		};
		const desktopEntry = {
			panes: [desktopPane],
			activePaneId: desktopPane.id,
			layout: '{"groups":[]}',
			arrangement: "anaconda.work-session-desktop/desktop",
			arrangementData: { windows: { pane_desktop_1: { x: 0, y: 0, width: 640, height: 480 } } },
		};
		const invalidArrangementEntry = {
			panes: [desktopPane],
			activePaneId: desktopPane.id,
			layout: null,
			arrangement: "",
			futureMeta: { version: 3 },
		};
		storage.saved.set("panes", {
			byWorkSession: {
				wses_desktop: desktopEntry,
				wses_invalid_arrangement: invalidArrangementEntry,
			},
		});

		const { panes, workSession, of } = await boot(storage);

		expect(of("wses_desktop")).toEqual({
			panes: [desktopPane],
			activePaneId: desktopPane.id,
			layout: '{"groups":[]}',
			arrangement: "anaconda.work-session-desktop/desktop",
		});
		expect(of("wses_invalid_arrangement")).toEqual({
			panes: [desktopPane],
			activePaneId: desktopPane.id,
			layout: null,
			arrangement: "tiles",
		});

		// Non-arrangement updates on an entry with extra future fields preserve them on disk.
		await panes.methods.update({
			workSessionId: "wses_invalid_arrangement",
			paneId: desktopPane.id,
			status: "busy",
		});
		const persistedInvalid = storage.saved.get("panes") as {
			byWorkSession: Record<string, Record<string, unknown>>;
		};
		expect(persistedInvalid.byWorkSession.wses_invalid_arrangement).toMatchObject({
			arrangement: "",
			futureMeta: { version: 3 },
		});

		// Mutating another work session succeeds and leaves the untouched desktop session intact on disk.
		const opened = await panes.methods.open({
			workSessionId: workSession.id,
			kind: "test.panes/editor",
		});
		await panes.methods.setLayout({ workSessionId: workSession.id, layout: '{"groups":[1]}' });
		await panes.methods.setArrangement({ workSessionId: workSession.id, arrangement: "carousel" });
		await panes.methods.close({ workSessionId: workSession.id, paneId: opened.id });

		const persisted = storage.saved.get("panes") as { byWorkSession: Record<string, unknown> };
		expect(persisted.byWorkSession.wses_desktop).toEqual(desktopEntry);

		// Non-arrangement updates on the normalized work session keep its future arrangement and
		// arrangementData intact on disk (e.g. automatic status updates from kilo.chat).
		await panes.methods.update({
			workSessionId: "wses_desktop",
			paneId: desktopPane.id,
			status: "busy",
		});
		const second = await panes.methods.open({
			workSessionId: "wses_desktop",
			kind: "test.panes/editor",
		});
		const persistedAfterNonArrangement = storage.saved.get("panes") as {
			byWorkSession: Record<string, Record<string, unknown>>;
		};
		expect(persistedAfterNonArrangement.byWorkSession.wses_desktop).toMatchObject({
			arrangement: "anaconda.work-session-desktop/desktop",
			arrangementData: desktopEntry.arrangementData,
		});

		// Explicit setArrangement replaces the arrangement on disk and persists cleanly.
		await panes.methods.setArrangement({ workSessionId: "wses_desktop", arrangement: "carousel" });
		await panes.methods.close({ workSessionId: "wses_desktop", paneId: desktopPane.id });

		const restarted = await boot(storage);
		expect(restarted.panesOf("wses_desktop")).toEqual({
			panes: [second],
			activePaneId: second.id,
			layout: '{"groups":[]}',
			arrangement: "carousel",
		});
	});

	it("salvages valid panes from partially corrupt entries, skips unrecoverable and unsafe keys", async () => {
		const storage = storageWithWorkspaces();
		const validPane = {
			id: "pane_good",
			kind: "test.panes/terminal",
			title: "Terminal",
			metadata: {},
			ordinal: 1,
		};
		const byWorkSessionWithProto = JSON.parse(
			JSON.stringify({
				wses_partial: {
					panes: [validPane, { id: "", kind: 42 }, null],
					activePaneId: "pane_dropped",
					layout: 123,
					arrangement: "anaconda.work-session-desktop/desktop",
				},
				wses_unrecoverable_null: null,
				wses_unrecoverable_shape: { arrangement: "tiles" },
				constructor: { panes: [], activePaneId: null, layout: null, arrangement: "tiles" },
			}).replace(
				"{",
				'{"__proto__":{"panes":[],"activePaneId":null,"layout":null,"arrangement":"tiles"},',
			),
		);
		storage.saved.set("panes", { byWorkSession: byWorkSessionWithProto });

		const { panes, workSession, of } = await boot(storage);

		expect(of("wses_partial")).toEqual({
			panes: [validPane],
			activePaneId: validPane.id,
			layout: null,
			arrangement: "anaconda.work-session-desktop/desktop",
		});
		expect(of("wses_unrecoverable_null")).toBeUndefined();
		expect(of("wses_unrecoverable_shape")).toBeUndefined();

		await panes.methods.open({ workSessionId: workSession.id, kind: "test.panes/terminal" });
		expect(of()?.panes).toHaveLength(1);
		const persistedAfterWrite = storage.saved.get("panes") as {
			byWorkSession: Record<string, unknown>;
		};
		expect(Object.hasOwn(persistedAfterWrite.byWorkSession, "__proto__")).toBe(false);
		expect(Object.hasOwn(persistedAfterWrite.byWorkSession, "constructor")).toBe(false);

		await expect(
			panes.methods.open({ workSessionId: "__proto__", kind: "test.panes/terminal" }),
		).rejects.toThrow(/Invalid work session id/);

		// Corrupt top-level byWorkSession recovers to empty state.
		const corruptStorage = storageWithWorkspaces();
		corruptStorage.saved.set("panes", { byWorkSession: "not-a-record" });
		const recovered = await boot(corruptStorage);
		expect(recovered.panes.getState()).toEqual({ byWorkSession: {} });
		await recovered.panes.methods.open({
			workSessionId: recovered.workSession.id,
			kind: "test.panes/terminal",
		});
		expect(recovered.of()?.panes).toHaveLength(1);
	});
});

describe("pane telemetry", () => {
	it("reports panes opened and closed by origin's pane type", async () => {
		const delivered: TelemetryEnvelope[] = [];
		const sink = testPlugin("test.sink", {
			manifest: { contributes: { extensions: { "kernel/telemetry-sink": [{ id: "sink" }] } } },
			entry: {
				register: (sdk) => {
					sdk.extensions.implement(KernelTelemetrySink, "sink", {
						deliver: (envelope) => {
							if (envelope.name.startsWith("Pane ")) delivered.push(envelope);
						},
					});
				},
			},
		});
		const booted = await bootWorkSessions({ plugins: [contributor, sink] });
		booted.kernel.kernelSdk.domainObjects.provide(KernelDataCollection, () => ({
			initialState: { choice: true, allowed: true, installationId: "i", environment: "stable" },
			methods: { setChoice: () => {} },
		}));
		const { id } = await booted.workSessions.methods.create({});

		const pane = await booted.panes.methods.open({
			workSessionId: id,
			kind: "test.panes/terminal",
		});
		await booted.panes.methods.close({ workSessionId: id, paneId: pane.id });

		await vi.waitFor(() =>
			expect(delivered.map(({ name, data }) => [name, data])).toEqual([
				["Pane Opened", { paneType: "test.panes/terminal" }],
				["Pane Closed", { paneType: "test.panes/terminal" }],
			]),
		);
	});

	it("names bundled kinds as origin did", () => {
		expect(paneTypeOf("kilo.chat/agent")).toBe("chat");
		expect(paneTypeOf("kilo.terminal/terminal")).toBe("terminal.terminal");
		expect(paneTypeOf("acme.tools/thing")).toBe("acme.tools/thing");
	});
});

describe("opener globs", () => {
	it("match within a segment, across segments, and one character", () => {
		expect(globToRegExp("*.ipynb").test("deep/dir/a.ipynb")).toBe(true);
		expect(globToRegExp("src/*.ts").test("src/a/b.ts")).toBe(false);
		expect(globToRegExp("src/**/*.ts").test("src/a/b.ts")).toBe(true);
		expect(globToRegExp("file?.txt").test("file1.txt")).toBe(true);
		expect(globToRegExp("a+b.txt").test("a+b.txt")).toBe(true);
	});
});
