import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { createMemoryStorage } from "@kilo-desktop/kernel/testing";

import type { LayoutTemplate } from "../../contracts";
import { bootWorkSessions } from "../test-boot";

const TEMPLATE: LayoutTemplate = {
	version: 2,
	arrangement: "tiles",
	slots: [
		{ id: "slot-1", kind: "kilo.chat/agent" },
		{ id: "slot-2", kind: "kilo.terminal/terminal" },
	],
	groups: [
		{ id: "g1", tabs: ["slot-1"], activePaneId: "slot-1", width: 480, pinned: false },
		{ id: "g2", tabs: ["slot-2"], activePaneId: "slot-2", width: 360, pinned: false },
	],
};

async function boot(
	options: {
		origin?: unknown;
		originFile?: string;
		storage?: ReturnType<typeof createMemoryStorage>;
	} = {},
) {
	let id = 0;
	const dir = await mkdtemp(path.join(tmpdir(), "layouts-"));
	const originFile = options.originFile ?? path.join(dir, "layout-presets.json");
	if (options.origin !== undefined) {
		await writeFile(
			originFile,
			typeof options.origin === "string" ? options.origin : JSON.stringify(options.origin),
		);
	}
	const storage = options.storage ?? createMemoryStorage("/data/kilo.work-sessions");
	const booted = await bootWorkSessions({
		storage,
		core: false,
		options: {
			layoutPresets: () => ({ originLayouts: originFile, createId: () => `preset-${++id}` }),
		},
	});
	return { layouts: booted.layoutPresets(), storage };
}

describe("layout presets", () => {
	it("saves, renames, defaults and removes presets, keeping them across restarts", async () => {
		const { layouts, storage } = await boot();

		const code = await layouts.methods.save({
			name: "Code",
			template: TEMPLATE,
			makeDefault: true,
		});
		await layouts.methods.save({ name: "Review", template: TEMPLATE });
		await layouts.methods.rename({ id: code.id, name: "Coding" });
		await layouts.methods.save({
			id: code.id,
			name: "Coding",
			template: { ...TEMPLATE, arrangement: "carousel" },
		});

		expect(layouts.getState()).toMatchObject({
			presets: [
				{ id: "preset-1", name: "Coding", template: { arrangement: "carousel" } },
				{ id: "preset-2", name: "Review" },
			],
			defaultPresetId: "preset-1",
		});

		await layouts.methods.remove({ id: "preset-1" });
		const restarted = await boot({ storage });
		expect(restarted.layouts.getState()).toMatchObject({
			presets: [{ id: "preset-2" }],
			defaultPresetId: null,
		});
		await restarted.layouts.methods.setDefault({ id: "preset-2" });
		expect(restarted.layouts.getState().defaultPresetId).toBe("preset-2");
		await restarted.layouts.methods.setDefault({ id: null });
		expect(restarted.layouts.getState().defaultPresetId).toBeNull();
		await expect(layouts.methods.rename({ id: "gone", name: "x" })).rejects.toMatchObject({
			code: "NOT_FOUND",
		});
		await expect(layouts.methods.setDefault({ id: "gone" })).rejects.toMatchObject({
			code: "NOT_FOUND",
		});
	});

	it("refuses templates that don't hold together", async () => {
		const { layouts } = await boot();

		await expect(
			layouts.methods.save({
				name: "Broken",
				template: { ...TEMPLATE, groups: [TEMPLATE.groups[0]!] },
			}),
		).rejects.toMatchObject({ code: "VALIDATION" });
	});

	it("persists optional arrangementData on templates and rejects oversized payloads", async () => {
		const { layouts, storage } = await boot();
		const arrangementData = {
			"test.arrangements/floating": {
				frames: { g1: { x: 40, y: 50, width: 480, height: 360, zIndex: 1 } },
			},
		};

		const saved = await layouts.methods.save({
			name: "Floating",
			template: {
				...TEMPLATE,
				arrangement: "test.arrangements/floating",
				arrangementData,
			},
		});
		expect(saved.template.arrangementData).toEqual(arrangementData);

		const restarted = await boot({ storage });
		expect(restarted.layouts.getState().presets[0]?.template.arrangementData).toEqual(
			arrangementData,
		);

		await expect(
			layouts.methods.save({
				name: "Huge",
				template: {
					...TEMPLATE,
					arrangementData: {
						"test.arrangements/floating": { blob: "x".repeat(60_000) },
					},
				},
			}),
		).rejects.toMatchObject({ code: "VALIDATION" });
	});

	it("adopts origin's presets once, mapping slot types to pane kinds", async () => {
		const v1 = (slots: { id: string; type: string }[]) => ({
			version: 1,
			arrangement: "tiles",
			slots,
			groups: slots.map((slot, index) => ({
				id: `g${index}`,
				tabs: [slot.id],
				activePaneId: slot.id,
				width: 400,
				pinned: false,
			})),
		});
		const { layouts, storage } = await boot({
			origin: {
				version: 1,
				state: {
					presets: [
						{
							id: "a",
							name: "Code",
							template: v1([
								{ id: "s1", type: "chat" },
								{ id: "s2", type: "terminal" },
							]),
						},
						{ id: "b", name: "Odd", template: v1([{ id: "s1", type: "mystery" }]) },
					],
					defaultPresetId: "a",
				},
			},
		});

		expect(layouts.getState()).toEqual({
			presets: [
				{
					id: "a",
					name: "Code",
					template: expect.objectContaining({
						version: 2,
						slots: [
							{ id: "s1", kind: "kilo.chat/agent" },
							{ id: "s2", kind: "kilo.terminal/terminal" },
						],
					}),
				},
			],
			defaultPresetId: "a",
		});
		await layouts.methods.remove({ id: "a" });
		const again = await boot({
			storage,
			origin: { version: 1, state: { presets: [], defaultPresetId: null } },
		});
		expect(again.layouts.getState().presets).toEqual([]);
	});

	it("starts empty when origin's file is missing or unreadable", async () => {
		const missing = await boot();
		const unreadable = await boot({ origin: "{nope" });
		const unknownVersion = await boot({ origin: { version: 9, state: {} } });

		for (const { layouts } of [missing, unreadable, unknownVersion]) {
			expect(layouts.getState()).toEqual({ presets: [], defaultPresetId: null });
		}
	});

	it("tries origin's presets again next launch when the file can't be read", async () => {
		const storage = createMemoryStorage("/data/kilo.work-sessions");
		const originFile = path.join(await mkdtemp(path.join(tmpdir(), "layouts-")), "presets.json");
		await mkdir(originFile);
		const blocked = await boot({ storage, originFile });
		expect(blocked.layouts.getState().presets).toEqual([]);

		await rm(originFile, { recursive: true });
		const template = {
			version: 1,
			arrangement: "tiles",
			slots: [{ id: "s1", type: "chat" }],
			groups: [{ id: "g1", tabs: ["s1"], activePaneId: "s1", width: 400, pinned: false }],
		};
		const again = await boot({
			storage,
			originFile,
			origin: { version: 1, state: { presets: [{ id: "a", name: "Code", template }] } },
		});

		expect(again.layouts.getState().presets.map(({ id }) => id)).toEqual(["a"]);
	});

	it("adds origin's presets to ones saved here while its file couldn't be read", async () => {
		const storage = createMemoryStorage("/data/kilo.work-sessions");
		const originFile = path.join(await mkdtemp(path.join(tmpdir(), "layouts-")), "presets.json");
		await mkdir(originFile);
		const blocked = await boot({ storage, originFile });
		await blocked.layouts.methods.save({ name: "Mine", template: TEMPLATE, makeDefault: true });

		await rm(originFile, { recursive: true });
		const template = {
			version: 1,
			arrangement: "tiles",
			slots: [{ id: "s1", type: "chat" }],
			groups: [{ id: "g1", tabs: ["s1"], activePaneId: "s1", width: 400, pinned: false }],
		};
		const again = await boot({
			storage,
			originFile,
			origin: {
				version: 1,
				state: {
					presets: [
						{ id: "preset-1", name: "Clash", template },
						{ id: "a", name: "Code", template },
					],
					defaultPresetId: "a",
				},
			},
		});

		expect(again.layouts.getState()).toEqual({
			presets: [
				expect.objectContaining({ id: "preset-1", name: "Mine" }),
				expect.objectContaining({ id: "a", name: "Code" }),
			],
			defaultPresetId: "preset-1",
		});
	});

	it("preserves custom arrangements and extra fields on disk across mutations, and falls back invalid arrangements to tiles", async () => {
		const storage = createMemoryStorage("/data/kilo.work-sessions");
		const desktopPreset = {
			id: "desktop-1",
			name: "Desktop",
			template: {
				...TEMPLATE,
				arrangement: "anaconda.work-session-desktop/desktop",
				arrangementData: { windows: { "slot-1": { x: 10, y: 20, width: 600, height: 400 } } },
			},
			futureMeta: { version: 3 },
		};
		const invalidArrangementPreset = {
			id: "invalid-arr-1",
			name: "Legacy",
			template: {
				...TEMPLATE,
				arrangement: "",
			},
		};
		const validPreset = { id: "valid-1", name: "Tiles", template: TEMPLATE };
		storage.saved.set("layout-presets", {
			presets: [validPreset, desktopPreset, invalidArrangementPreset],
			defaultPresetId: " desktop-1 ",
			importedFromOrigin: true,
		});

		const { layouts } = await boot({ storage });

		expect(layouts.getState()).toEqual({
			presets: [
				validPreset,
				{
					id: "desktop-1",
					name: "Desktop",
					template: desktopPreset.template,
				},
				{
					id: "invalid-arr-1",
					name: "Legacy",
					template: { ...TEMPLATE, arrangement: "tiles" },
				},
			],
			defaultPresetId: "desktop-1",
		});

		// Mutating an unrelated preset succeeds and keeps the untouched future preset intact on disk.
		await layouts.methods.rename({ id: "valid-1", name: "Renamed Tiles" });
		await layouts.methods.save({ name: "Added", template: TEMPLATE });
		expect(layouts.getState().presets.map((preset) => [preset.id, preset.name])).toEqual([
			["valid-1", "Renamed Tiles"],
			["desktop-1", "Desktop"],
			["invalid-arr-1", "Legacy"],
			["preset-1", "Added"],
		]);
		const persisted = storage.saved.get("layout-presets") as { presets: unknown[] };
		expect(persisted.presets[1]).toEqual(desktopPreset);

		// Renaming the preset updates its name while preserving its future fields on disk.
		await layouts.methods.rename({ id: "desktop-1", name: "Desktop Renamed" });
		const afterRename = storage.saved.get("layout-presets") as { presets: unknown[] };
		expect(afterRename.presets[1]).toEqual({ ...desktopPreset, name: "Desktop Renamed" });

		// Explicitly saving over the preset replaces its entry on disk.
		const replacementTemplate = { ...TEMPLATE, arrangement: "carousel" as const };
		await layouts.methods.save({
			id: "desktop-1",
			name: "Desktop Saved",
			template: replacementTemplate,
		});
		const afterSave = storage.saved.get("layout-presets") as { presets: unknown[] };
		expect(afterSave.presets[1]).toEqual({
			id: "desktop-1",
			name: "Desktop Saved",
			template: replacementTemplate,
		});

		await layouts.methods.remove({ id: "valid-1" });
		await layouts.methods.remove({ id: "invalid-arr-1" });
		const restarted = await boot({ storage });
		expect(restarted.layouts.getState()).toEqual({
			presets: [
				{
					id: "desktop-1",
					name: "Desktop Saved",
					template: replacementTemplate,
				},
				{ id: "preset-1", name: "Added", template: TEMPLATE },
			],
			defaultPresetId: "desktop-1",
		});
	});

	it("skips malformed and duplicate presets, clears defaultPresetId when its preset is dropped, and handles corrupt store shapes", async () => {
		const storage = createMemoryStorage("/data/kilo.work-sessions");
		const validPreset = { id: "good", name: "Good", template: TEMPLATE };
		const incompatibleDesktop = {
			id: "bad-desktop",
			name: "Incompatible Desktop",
			template: {
				version: 2,
				arrangement: "anaconda.work-session-desktop/desktop",
				arrangementData: { windows: {} },
				slots: [{ id: "slot-1", kind: "kilo.chat/agent" }],
				groups: [],
			},
		};
		storage.saved.set("layout-presets", {
			presets: [
				null,
				{ id: "broken", name: "" },
				incompatibleDesktop,
				validPreset,
				{ id: "good", name: "Duplicate", template: TEMPLATE },
			],
			defaultPresetId: "bad-desktop",
			importedFromOrigin: true,
		});

		const { layouts } = await boot({ storage });

		expect(layouts.getState()).toEqual({
			presets: [validPreset],
			defaultPresetId: null,
		});

		await layouts.methods.setDefault({ id: "good" });
		await layouts.methods.save({ name: "Second", template: TEMPLATE });
		expect(layouts.getState()).toMatchObject({
			presets: [{ id: "good" }, { id: "preset-1", name: "Second" }],
			defaultPresetId: "good",
		});

		// Non-array presets and non-string defaultPresetId recover cleanly.
		const corruptStorage = createMemoryStorage("/data/kilo.work-sessions");
		corruptStorage.saved.set("layout-presets", {
			presets: "not-an-array",
			defaultPresetId: 42,
			importedFromOrigin: true,
		});
		const recovered = await boot({ storage: corruptStorage });
		expect(recovered.layouts.getState()).toEqual({ presets: [], defaultPresetId: null });
		await recovered.layouts.methods.save({ name: "Fresh", template: TEMPLATE });
		expect(recovered.layouts.getState().presets).toHaveLength(1);
	});
});
