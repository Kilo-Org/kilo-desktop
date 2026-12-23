import { describe, expect, it } from "vitest";

import {
	addPane,
	createLayout,
	descriptor,
	moveGroup,
	movePaneToGroup,
	PANE_MIN_WIDTH,
	parseLayoutJson,
	removePane,
	serializeLayout,
	togglePin,
	type PaneDescriptor,
} from "@kilo-desktop/plugin-work-sessions/contracts";

import { DESKTOP_ARRANGEMENT_ID } from "../contracts";
import {
	captureDesktopTemplateData,
	clampDesktopFrames,
	DESKTOP_CASCADE_STEP,
	DESKTOP_DOCK_Z_BASE,
	DESKTOP_MINIMIZED_GAP,
	DESKTOP_MINIMIZED_WIDTH,
	DESKTOP_PADDING,
	DESKTOP_PINNED_Z_BASE,
	DESKTOP_TITLEBAR_HEIGHT,
	DESKTOP_WINDOW_MIN_HEIGHT,
	detachPaneToWindow,
	moveWindowFrame,
	raiseWindowFrame,
	readDesktopFrames,
	resizeWindowFrame,
	resolveDesktopFrames,
	resolveMinimizedDockSlots,
	restoreDesktopTemplateData,
	seedDesktopFrames,
	toggleWindowMinimized,
	writeDesktopFrames,
} from "./desktop-layout";

function pane(id: string, kind: PaneDescriptor["kind"] = "agent"): PaneDescriptor {
	return descriptor({ id, kind, title: id });
}

const VIEWPORT = { width: 1200, height: 800 };

describe("desktop WindowFrame persistence in arrangementData", () => {
	it("round-trips valid window frames and ignores unknown or malformed ones", () => {
		const layout = seedDesktopFrames(createLayout([pane("a"), pane("b")]), VIEWPORT);
		const serialized = serializeLayout(layout);
		const reparsed = parseLayoutJson(serialized)!;
		expect(readDesktopFrames(reparsed)).toEqual(readDesktopFrames(layout));

		const raw = JSON.parse(serialized) as Record<string, unknown>;
		const data = (raw.arrangementData as Record<string, Record<string, unknown>>)[
			DESKTOP_ARRANGEMENT_ID
		]!;
		data.frames = {
			...(data.frames as Record<string, unknown>),
			"group:missing": { x: 10, y: 10, width: 300, height: 300, zIndex: 9 },
			"group:b": { x: "bad", y: 10, width: 300, height: 300, zIndex: 2 },
		};
		const cleaned = readDesktopFrames(parseLayoutJson(raw)!);
		expect(cleaned["group:a"]).toBeDefined();
		expect(cleaned["group:missing"]).toBeUndefined();
		expect(cleaned["group:b"]).toBeUndefined();
	});

	it("ignores frames for closed or merged groups", () => {
		let layout = seedDesktopFrames(createLayout([pane("a"), pane("b"), pane("c")]), VIEWPORT);
		expect(Object.keys(readDesktopFrames(layout)).sort()).toEqual([
			"group:a",
			"group:b",
			"group:c",
		]);

		layout = removePane(layout, "c");
		expect(readDesktopFrames(layout)["group:c"]).toBeUndefined();
		expect(readDesktopFrames(layout)["group:a"]).toBeDefined();

		layout = movePaneToGroup(layout, "b", "group:a");
		expect(readDesktopFrames(layout)["group:b"]).toBeUndefined();
		expect(readDesktopFrames(layout)["group:a"]).toBeDefined();
	});
});

describe("seedDesktopFrames", () => {
	it("seeds side-by-side non-overlapping frames from existing columns on first entry", () => {
		const seeded = seedDesktopFrames(createLayout([pane("a"), pane("b")]), VIEWPORT);
		const frames = readDesktopFrames(seeded);
		const frameA = frames["group:a"]!;
		const frameB = frames["group:b"]!;

		expect(frameA.x).toBe(DESKTOP_PADDING);
		expect(frameA.y).toBe(DESKTOP_PADDING);
		expect(frameB.x).toBeGreaterThanOrEqual(frameA.x + frameA.width);
		expect(frameB.x + frameB.width).toBeLessThanOrEqual(VIEWPORT.width - DESKTOP_PADDING + 1);
		expect(frameA.height).toBe(VIEWPORT.height - DESKTOP_PADDING * 2);
		expect(frameB.height).toBe(VIEWPORT.height - DESKTOP_PADDING * 2);
	});

	it("preserves vertical stack proportions when seeding stacked columns", () => {
		let layout = createLayout([pane("a"), pane("b")]);
		layout = moveGroup(layout, "group:b", "group:a", "below");
		const frames = readDesktopFrames(seedDesktopFrames(layout, VIEWPORT));

		expect(frames["group:a"]!.x).toBe(frames["group:b"]!.x);
		expect(frames["group:a"]!.width).toBe(frames["group:b"]!.width);
		expect(frames["group:b"]!.y).toBeGreaterThan(frames["group:a"]!.y + frames["group:a"]!.height);
	});

	it("cascades windows when too many columns would squeeze below minimum width", () => {
		const layout = createLayout([pane("a"), pane("b"), pane("c"), pane("d"), pane("e"), pane("f")]);
		const seeded = seedDesktopFrames(layout, { width: 900, height: 600 });
		const frames = readDesktopFrames(seeded);

		for (const group of seeded.groups) {
			const frame = frames[group.id]!;
			expect(frame.width).toBeGreaterThanOrEqual(PANE_MIN_WIDTH);
			expect(frame.height).toBeGreaterThanOrEqual(DESKTOP_WINDOW_MIN_HEIGHT);
		}
		expect(frames["group:b"]!.x).toBe(frames["group:a"]!.x + DESKTOP_CASCADE_STEP);
		expect(frames["group:b"]!.y).toBe(frames["group:a"]!.y + DESKTOP_CASCADE_STEP);
	});

	it("places a newly opened pane beside the active window when space permits, else cascades", () => {
		let layout = writeDesktopFrames(createLayout([pane("a")]), {
			"group:a": { x: 20, y: 20, width: 420, height: 500, zIndex: 1 },
		});
		layout = addPane(layout, pane("b", "tool"));
		const placedBeside = readDesktopFrames(seedDesktopFrames(layout, VIEWPORT));
		expect(placedBeside["group:b"]!.x).toBeGreaterThanOrEqual(20 + 420);
		expect(placedBeside["group:b"]!.zIndex).toBeGreaterThan(placedBeside["group:a"]!.zIndex);

		let full = writeDesktopFrames(createLayout([pane("a")]), {
			"group:a": { x: 20, y: 20, width: 1000, height: 500, zIndex: 1 },
		});
		full = addPane(full, pane("b", "tool"));
		const cascaded = readDesktopFrames(seedDesktopFrames(full, VIEWPORT));
		expect(cascaded["group:b"]!.x).toBe(20 + DESKTOP_CASCADE_STEP);
		expect(cascaded["group:b"]!.y).toBe(20 + DESKTOP_CASCADE_STEP);
	});
});

describe("move, resize, raise, clamp, detach, and minimize", () => {
	it("moves a window and keeps its titlebar reachable within the viewport", () => {
		const seeded = seedDesktopFrames(createLayout([pane("a")]), VIEWPORT);

		const moved = readDesktopFrames(moveWindowFrame(seeded, "group:a", 150, 90, VIEWPORT));
		expect(moved["group:a"]!.x).toBe(150);
		expect(moved["group:a"]!.y).toBe(90);

		const clampedTop = readDesktopFrames(moveWindowFrame(seeded, "group:a", -5000, -100, VIEWPORT));
		expect(clampedTop["group:a"]!.y).toBe(0);
		expect(clampedTop["group:a"]!.x + clampedTop["group:a"]!.width).toBeGreaterThanOrEqual(120);

		const clampedBottom = readDesktopFrames(
			moveWindowFrame(seeded, "group:a", 5000, 5000, VIEWPORT),
		);
		expect(clampedBottom["group:a"]!.y).toBe(VIEWPORT.height - DESKTOP_TITLEBAR_HEIGHT);
		expect(clampedBottom["group:a"]!.x).toBeLessThanOrEqual(VIEWPORT.width - 120);
	});

	it("resizes from any edge or corner while enforcing minimum dimensions and viewport bounds", () => {
		const layout = writeDesktopFrames(createLayout([pane("a")]), {
			"group:a": { x: 100, y: 100, width: 400, height: 300, zIndex: 1 },
		});

		expect(
			readDesktopFrames(resizeWindowFrame(layout, "group:a", "e", 120, 0, VIEWPORT))["group:a"],
		).toMatchObject({
			x: 100,
			y: 100,
			width: 520,
			height: 300,
		});
		expect(
			readDesktopFrames(resizeWindowFrame(layout, "group:a", "s", 0, 80, VIEWPORT))["group:a"],
		).toMatchObject({
			x: 100,
			y: 100,
			width: 400,
			height: 380,
		});
		expect(
			readDesktopFrames(resizeWindowFrame(layout, "group:a", "nw", -40, -50, VIEWPORT))["group:a"],
		).toMatchObject({
			x: 60,
			y: 50,
			width: 440,
			height: 350,
		});
		expect(
			readDesktopFrames(resizeWindowFrame(layout, "group:a", "nw", 500, 500, VIEWPORT))["group:a"],
		).toMatchObject({
			x: 100 + 400 - PANE_MIN_WIDTH,
			y: 100 + 300 - DESKTOP_WINDOW_MIN_HEIGHT,
			width: PANE_MIN_WIDTH,
			height: DESKTOP_WINDOW_MIN_HEIGHT,
		});
		expect(
			readDesktopFrames(resizeWindowFrame(layout, "group:a", "nw", -500, -500, VIEWPORT))[
				"group:a"
			],
		).toMatchObject({
			x: 0,
			y: 0,
			width: 500,
			height: 400,
		});
	});

	it("raises windows to front and keeps pinned windows above unpinned windows", () => {
		let layout = seedDesktopFrames(createLayout([pane("a"), pane("b"), pane("c")]), VIEWPORT);
		layout = togglePin(layout, "group:a");
		layout = raiseWindowFrame(layout, "group:b");

		const frames = resolveDesktopFrames(layout, VIEWPORT);
		expect(layout.activePaneId).toBe("b");
		expect(frames["group:b"]!.zIndex).toBeGreaterThan(frames["group:c"]!.zIndex);
		expect(frames["group:a"]!.zIndex).toBeGreaterThanOrEqual(DESKTOP_PINNED_Z_BASE);
		expect(frames["group:a"]!.zIndex).toBeGreaterThan(frames["group:b"]!.zIndex);
	});

	it("clamps frames cleanly when the viewport shrinks", () => {
		const layout = writeDesktopFrames(createLayout([pane("a")]), {
			"group:a": { x: 900, y: 650, width: 500, height: 400, zIndex: 1 },
		});
		const frame = readDesktopFrames(clampDesktopFrames(layout, { width: 800, height: 500 }))[
			"group:a"
		]!;
		expect(frame.y).toBeLessThanOrEqual(500 - DESKTOP_TITLEBAR_HEIGHT);
		expect(frame.x).toBeLessThanOrEqual(800 - 120);
	});

	it("detaches a tab from a multi-tab window into a new floating window at the drop point", () => {
		let layout = createLayout([pane("a"), pane("b")]);
		layout = movePaneToGroup(layout, "b", "group:a");
		layout = seedDesktopFrames(layout, VIEWPORT);

		const detached = detachPaneToWindow(layout, "b", { x: 320, y: 140 }, VIEWPORT);
		expect(detached.groups).toHaveLength(2);
		expect(detached.activePaneId).toBe("b");
		const newGroup = detached.groups.find((group) => group.tabs.some((tab) => tab.id === "b"))!;
		expect(newGroup.tabs.map((tab) => tab.id)).toEqual(["b"]);
		const frames = readDesktopFrames(detached);
		expect(frames[newGroup.id]).toMatchObject({ x: 320, y: 140 });
		expect(frames[newGroup.id]!.zIndex).toBeGreaterThan(frames["group:a"]!.zIndex);

		// Detaching a lone tab moves and raises its existing window instead of creating another group.
		const movedLone = detachPaneToWindow(detached, "b", { x: 420, y: 200 }, VIEWPORT);
		expect(movedLone.groups).toHaveLength(2);
		expect(readDesktopFrames(movedLone)[newGroup.id]).toMatchObject({ x: 420, y: 200 });
	});

	it("minimizes in-place, allows moving while minimized, and unfolds cleanly into view on restore", () => {
		const layout = writeDesktopFrames(
			{ ...createLayout([pane("a"), pane("b")]), activePaneId: "a" },
			{
				"group:a": { x: 40, y: 50, width: 440, height: 360, zIndex: 2 },
				"group:b": { x: 500, y: 50, width: 440, height: 360, zIndex: 1 },
			},
		);

		const minimized = toggleWindowMinimized(layout, "group:a", VIEWPORT);
		expect(readDesktopFrames(minimized)["group:a"]!.minimized).toBe(true);
		expect(minimized.activePaneId).toBe("b");

		const reparsed = parseLayoutJson(serializeLayout(minimized))!;
		expect(readDesktopFrames(reparsed)["group:a"]?.minimized).toBe(true);

		const parked = raiseWindowFrame(
			moveWindowFrame(minimized, "group:a", 960, 740, VIEWPORT),
			"group:a",
		);
		const parkedFrame = readDesktopFrames(parked)["group:a"]!;
		expect(parkedFrame).toMatchObject({
			minimized: true,
			width: 440,
			height: 360,
			x: 960,
			y: 740,
		});

		const restored = toggleWindowMinimized(parked, "group:a", VIEWPORT);
		const restoredFrames = readDesktopFrames(restored);
		expect(restoredFrames["group:a"]!.minimized).toBeUndefined();
		expect(restored.activePaneId).toBe("a");
		expect(restoredFrames["group:a"]!.x + restoredFrames["group:a"]!.width).toBeLessThanOrEqual(
			VIEWPORT.width,
		);
		expect(restoredFrames["group:a"]!.y + restoredFrames["group:a"]!.height).toBeLessThanOrEqual(
			VIEWPORT.height,
		);
		expect(restoredFrames["group:a"]!.zIndex).toBeGreaterThan(restoredFrames["group:b"]!.zIndex);
	});

	it("docks minimized windows in right-hand columns and reflows columns when viewport height or width changes", () => {
		const layout = writeDesktopFrames(createLayout([pane("a"), pane("b"), pane("c"), pane("d")]), {
			"group:a": { x: 20, y: 20, width: 320, height: 240, zIndex: 1, minimized: true },
			"group:b": { x: 60, y: 60, width: 320, height: 240, zIndex: 2, minimized: true },
			"group:c": { x: 100, y: 100, width: 320, height: 240, zIndex: 3, minimized: true },
			"group:d": { x: 140, y: 140, width: 320, height: 240, zIndex: 4 },
		});
		const frames = readDesktopFrames(layout);

		// Tall viewport: all 3 minimized windows stack bottom-up in column 0 at the bottom-right.
		const tall = resolveMinimizedDockSlots(layout, frames, { width: 1000, height: 600 });
		expect(Object.keys(tall)).toEqual(["group:a", "group:b", "group:c"]);
		expect(tall["group:d"]).toBeUndefined();
		expect(tall["group:a"]).toEqual({
			right: DESKTOP_PADDING,
			bottom: DESKTOP_PADDING,
			width: DESKTOP_MINIMIZED_WIDTH,
			column: 0,
			row: 0,
			zIndex: DESKTOP_DOCK_Z_BASE,
		});
		expect(tall["group:b"]).toEqual({
			right: DESKTOP_PADDING,
			bottom: DESKTOP_PADDING + DESKTOP_TITLEBAR_HEIGHT + DESKTOP_MINIMIZED_GAP,
			width: DESKTOP_MINIMIZED_WIDTH,
			column: 0,
			row: 1,
			zIndex: DESKTOP_DOCK_Z_BASE,
		});
		expect(tall["group:a"]!.zIndex).toBeLessThan(frames["group:d"]!.zIndex);
		expect(tall["group:c"]!.column).toBe(0);
		expect(tall["group:c"]!.row).toBe(2);

		// Short viewport (fits 2 rows per column): 3rd minimized window wraps into column 1 to the left.
		const short = resolveMinimizedDockSlots(layout, frames, { width: 800, height: 120 });
		expect(short["group:a"]).toMatchObject({ column: 0, row: 0, right: DESKTOP_PADDING });
		expect(short["group:b"]).toMatchObject({ column: 0, row: 1, right: DESKTOP_PADDING });
		expect(short["group:c"]).toMatchObject({
			column: 1,
			row: 0,
			right: DESKTOP_PADDING + DESKTOP_MINIMIZED_WIDTH + DESKTOP_MINIMIZED_GAP,
			bottom: DESKTOP_PADDING,
		});

		// Very narrow viewport: right offset clamps so wrapped columns stay visible inside the viewport.
		const narrow = resolveMinimizedDockSlots(layout, frames, { width: 260, height: 120 });
		expect(narrow["group:c"]!.right + narrow["group:c"]!.width).toBeLessThanOrEqual(260);
	});

	it("appends each newly minimized window to the bottom of the dock in minimize order", () => {
		let layout = writeDesktopFrames(createLayout([pane("a"), pane("b"), pane("c")]), {
			"group:a": { x: 20, y: 20, width: 320, height: 240, zIndex: 1 },
			"group:b": { x: 60, y: 60, width: 320, height: 240, zIndex: 2 },
			"group:c": { x: 100, y: 100, width: 320, height: 240, zIndex: 3 },
		});

		// Minimize out of group creation order: c first, then a, then b.
		layout = toggleWindowMinimized(layout, "group:c", VIEWPORT);
		layout = toggleWindowMinimized(layout, "group:a", VIEWPORT);
		layout = toggleWindowMinimized(layout, "group:b", VIEWPORT);

		const slots = resolveMinimizedDockSlots(layout, readDesktopFrames(layout), VIEWPORT);
		expect(slots["group:c"]).toMatchObject({ column: 0, row: 0 });
		expect(slots["group:a"]).toMatchObject({ column: 0, row: 1 });
		expect(slots["group:b"]).toMatchObject({ column: 0, row: 2 });

		// Restoring c shifts a & b up; minimizing c again appends it at the bottom.
		layout = toggleWindowMinimized(layout, "group:c", VIEWPORT);
		expect(readDesktopFrames(layout)["group:c"]!.minimizedOrder).toBeUndefined();
		layout = toggleWindowMinimized(layout, "group:c", VIEWPORT);

		const afterReMinimize = resolveMinimizedDockSlots(layout, readDesktopFrames(layout), VIEWPORT);
		expect(afterReMinimize["group:a"]).toMatchObject({ column: 0, row: 0 });
		expect(afterReMinimize["group:b"]).toMatchObject({ column: 0, row: 1 });
		expect(afterReMinimize["group:c"]).toMatchObject({ column: 0, row: 2 });
	});
});

describe("desktop template capture and restore", () => {
	it("captures surviving group frames re-keyed to template ids, normalizing z-order and omitting unmapped groups", () => {
		let layout = createLayout([
			pane("secret-a"),
			pane("secret-b"),
			pane("omitted-doc", "document"),
		]);
		layout = togglePin(layout, "group:secret-a");
		layout = writeDesktopFrames(layout, {
			"group:secret-a": { x: 40, y: 60, width: 420, height: 320, zIndex: 1005 },
			"group:secret-b": { x: 500, y: 120, width: 380, height: 280, zIndex: 7, minimized: true },
			"group:omitted-doc": { x: 20, y: 20, width: 300, height: 200, zIndex: 9 },
		});

		const captured = captureDesktopTemplateData(
			layout,
			new Map([
				["group:secret-a", "group-1"],
				["group:secret-b", "group-2"],
			]),
		);

		expect(captured).toEqual({
			frames: {
				"group-1": { x: 40, y: 60, width: 420, height: 320, zIndex: DESKTOP_PINNED_Z_BASE + 1 },
				"group-2": { x: 500, y: 120, width: 380, height: 280, zIndex: 1, minimized: true },
			},
		});
		expect(JSON.stringify(captured)).not.toMatch(/secret|omitted/);
	});

	it("returns undefined when no surviving group has a stored frame", () => {
		const layout = createLayout([pane("a")]);
		expect(captureDesktopTemplateData(layout, new Map([["group:a", "group-1"]]))).toBeUndefined();
	});

	it("restores saved frames onto built group ids, leaves extra groups for seeding, and ignores malformed data", () => {
		const saved = {
			frames: {
				"group-1": { x: 80, y: 90, width: 460, height: 340, zIndex: 2 },
				"group-2": { x: 560, y: 140, width: 360, height: 260, zIndex: 1, minimized: true },
				"group-dropped": { x: 10, y: 10, width: 300, height: 200, zIndex: 3 },
				"group-bad": { x: "nope", y: 10, width: 300, height: 200, zIndex: 4 },
			},
		};
		const built = createLayout([pane("p1"), pane("p2"), pane("extra")]);
		const groupIdMap = new Map([
			["group-1", "group:p1"],
			["group-2", "group:p2"],
			["group-bad", "group:missing"],
		]);

		const restored = restoreDesktopTemplateData(saved, built, groupIdMap);
		expect(readDesktopFrames(restored)).toEqual({
			"group:p1": { x: 80, y: 90, width: 460, height: 340, zIndex: 2 },
			"group:p2": { x: 560, y: 140, width: 360, height: 260, zIndex: 1, minimized: true },
		});

		// Unmapped extra groups are placed by seedDesktopFrames without moving restored windows.
		const seededFrames = readDesktopFrames(seedDesktopFrames(restored, VIEWPORT));
		expect(seededFrames["group:p1"]).toMatchObject({ x: 80, y: 90, width: 460, height: 340 });
		expect(seededFrames["group:p2"]).toMatchObject({
			x: 560,
			y: 140,
			width: 360,
			height: 260,
			minimized: true,
		});
		expect(seededFrames["group:extra"]).toBeDefined();

		// Malformed or empty payloads leave the layout untouched.
		expect(restoreDesktopTemplateData(null, built, groupIdMap)).toBe(built);
		expect(restoreDesktopTemplateData({ frames: "bad" }, built, groupIdMap)).toBe(built);
		expect(restoreDesktopTemplateData({ frames: {} }, built, groupIdMap)).toBe(built);
	});
});
