import { afterEach, describe, expect, it } from "vitest";

import {
	KernelDataCollection,
	KernelTelemetrySink,
	type TelemetryEnvelope,
} from "@kilo-desktop/kernel";
import { createMainKernel, type MainKernel } from "@kilo-desktop/kernel/main";
import { createMemoryStorage, createTestHost, testManifest } from "@kilo-desktop/kernel/testing";
import { createPluginHost, type PluginHost } from "@kilo-desktop/kernel/testing/plugin-host";
import { DEFAULT_READING_SETTINGS } from "@kilo-desktop/ui/lib/reading/settings";

import manifest from "../../../plugin.json";
import { ReadingPreferences, WORK_SESSIONS_DEFINITIONS } from "../../contracts";
import { activateReadingPreferences } from ".";

const hosts: PluginHost[] = [];

afterEach(async () => {
	for (const host of hosts.splice(0)) await host.dispose();
});

const DAY = 24 * 60 * 60_000;

async function boot(
	options: { storage?: ReturnType<typeof createMemoryStorage>; now?: () => number } = {},
) {
	const envelopes: TelemetryEnvelope[] = [];
	const storage = options.storage ?? createMemoryStorage("/data/kilo.work-sessions");
	let presetIds = 0;
	const host = await createPluginHost(
		[
			{
				manifest,
				definitions: WORK_SESSIONS_DEFINITIONS,
				main: {
					register: (sdk) =>
						activateReadingPreferences(sdk, {
							now: options.now ?? (() => DAY * 10),
							createPresetId: () => `preset-${++presetIds}`,
						}),
				},
				web: { register: () => {} },
			},
			{
				manifest: testManifest("acme.sink", {
					contributes: { extensions: { "kernel/telemetry-sink": [{ id: "sink" }] } },
				}),
				main: {
					register: (sdk) => {
						sdk.extensions.implement(KernelTelemetrySink, "sink", {
							deliver: (envelope) => void envelopes.push(envelope),
						});
					},
				},
			},
		],
		{
			mainHostServices: (pluginId) =>
				pluginId === "kilo.work-sessions"
					? { storage }
					: { storage: createMemoryStorage(`/m/${pluginId}`) },
		},
	);
	hosts.push(host);
	host.main.kernelSdk.domainObjects.provide(KernelDataCollection, () => ({
		initialState: { choice: true, allowed: true, installationId: "i", environment: "preview" },
		methods: { setChoice: () => {} },
	}));
	const preferences = host.main.kernelSdk.domainObjects.get(ReadingPreferences)!;
	const settings = () => preferences.getState().settings;
	const presets = () => ({
		presets: preferences.getState().presets,
		activePresetId: preferences.getState().activePresetId,
	});
	const sent = () => envelopes.map(({ name, data }) => ({ name, data }));
	return { host, preferences, settings, presets, storage, sent };
}

describe("reading preferences (main)", () => {
	it("starts from the defaults and keeps changes across restarts when no presets exist", async () => {
		const { preferences, settings, storage } = await boot();
		expect(settings()).toEqual(DEFAULT_READING_SETTINGS);
		expect(settings().dimOtherParagraphs).toBe(false);

		await preferences.methods.update({
			background: "sepia",
			dimOtherParagraphs: true,
			font: "serif",
			columnWidth: 2,
		});
		await preferences.methods.update({ textSizeStep: 2 });

		const restarted = await boot({ storage });
		expect(restarted.settings()).toEqual({
			background: "sepia",
			dimOtherParagraphs: true,
			font: "serif",
			textSizeStep: 2,
			lineSpacing: 1,
			columnWidth: 2,
		});
	});

	it("rejects values out of range", async () => {
		const { preferences } = await boot();

		await expect(preferences.methods.update({ textSizeStep: 11 })).rejects.toThrow();
		await expect(preferences.methods.update({ columnWidth: 3 as never })).rejects.toThrow();
		await expect(
			preferences.methods.update({ background: "solarized" as never }),
		).rejects.toThrow();
	});

	it("reports the preferences once a day, content-free", async () => {
		let now = DAY * 10;
		const storage = createMemoryStorage("/data/kilo.work-sessions");
		const first = await boot({ storage, now: () => now });

		await expect.poll(first.sent).toEqual([
			{
				name: "Reading Preferences Snapshot",
				data: {
					background: "auto",
					dimOtherParagraphs: false,
					font: "sans",
					textSizeStep: 0,
					lineSpacing: 1,
					columnWidth: 0,
					isDefault: true,
				},
			},
		]);
		await first.host.dispose();
		hosts.splice(0);

		now += DAY / 2;
		const sameDay = await boot({ storage, now: () => now });
		// The decision is made at boot: a send would have moved this on.
		expect(storage.saved.get("reading-preferences")).toMatchObject({ lastSnapshotAt: DAY * 10 });
		expect(sameDay.sent()).toEqual([]);
	});
});

describe("reading activation (main)", () => {
	const kernels: MainKernel[] = [];
	afterEach(async () => {
		for (const kernel of kernels.splice(0)) await kernel.stop();
	});

	it("activates when data collection is already allowed, as at app start", async () => {
		const envelopes: TelemetryEnvelope[] = [];
		const activationErrors: unknown[] = [];
		const kernel = createMainKernel({
			host: createTestHost(),
			registrations: [
				{
					manifest: testManifest("acme.sink", {
						contributes: { extensions: { "kernel/telemetry-sink": [{ id: "sink" }] } },
					}),
					entry: {
						register: (sdk) => {
							sdk.extensions.implement(KernelTelemetrySink, "sink", {
								deliver: (envelope) => void envelopes.push(envelope),
							});
						},
					},
				},
				{
					manifest,
					definitions: WORK_SESSIONS_DEFINITIONS,
					entry: {
						register: (sdk) => activateReadingPreferences(sdk, { now: () => DAY * 10 }),
					},
				},
			],
			hostServices: (pluginId) => ({ storage: createMemoryStorage(`/data/${pluginId}`) }),
			logger: {
				debug: () => {},
				info: () => {},
				warn: () => {},
				error: (...args: unknown[]) => void activationErrors.push(args),
			},
		});
		kernels.push(kernel);
		kernel.kernelSdk.domainObjects.provide(KernelDataCollection, () => ({
			initialState: { choice: true, allowed: true, installationId: "i", environment: "preview" },
			methods: { setChoice: () => {} },
		}));

		await kernel.start();

		expect(activationErrors).toEqual([]);
		await expect
			.poll(() => envelopes.map(({ name }) => name))
			.toEqual(["Reading Preferences Snapshot"]);
	});
});

describe("reading presets (main)", () => {
	const LATE_NIGHT = {
		background: "dark",
		dimOtherParagraphs: true,
		font: "serif",
		textSizeStep: 2,
		lineSpacing: 2,
		columnWidth: 1,
	} as const;

	const DAYTIME = {
		background: "light",
		dimOtherParagraphs: false,
		font: "sans",
		textSizeStep: 0,
		lineSpacing: 1,
		columnWidth: 0,
	} as const;

	it("starts empty", async () => {
		const { presets } = await boot();
		expect(presets()).toEqual({ presets: [], activePresetId: null });
	});

	it("saves the current settings as the active preset and materializes fallbackBackground when background is null", async () => {
		let now = 1_000;
		const { preferences, settings, presets } = await boot({ now: () => now });

		const first = await preferences.methods.savePreset({
			name: "  First preset ",
			fallbackBackground: "dark",
		});
		expect(first).toEqual({
			id: "preset-1",
			name: "First preset",
			settings: { ...DEFAULT_READING_SETTINGS, background: "dark" },
			updatedAt: 1_000,
		});
		expect(settings().background).toBe("dark");
		expect(presets()).toEqual({
			presets: [first],
			activePresetId: "preset-1",
		});

		now = 2_000;
		await preferences.methods.update(LATE_NIGHT);
		const second = await preferences.methods.savePreset({ name: "Late night" });
		expect(second.updatedAt).toBe(2_000);
		expect(presets().activePresetId).toBe("preset-2");
	});

	it("applies a preset to Reading and marks it active, keeping that selection in-session", async () => {
		let now = 1_000;
		const { preferences, settings, presets } = await boot({ now: () => now });
		await preferences.methods.update(LATE_NIGHT);
		await preferences.methods.savePreset({ name: "Late night" });
		now = 2_000;
		await preferences.methods.update(DAYTIME);
		await preferences.methods.savePreset({ name: "Daytime" });

		await preferences.methods.applyPreset({ id: "preset-1" });

		expect(settings()).toEqual(LATE_NIGHT);
		expect(presets().activePresetId).toBe("preset-1");
	});

	it("apply(null) resets to standard settings with no preset active", async () => {
		const { preferences, settings, presets } = await boot();
		await preferences.methods.update(LATE_NIGHT);
		await preferences.methods.savePreset({ name: "Late night" });

		await preferences.methods.applyPreset({ id: null });

		expect(settings()).toEqual(DEFAULT_READING_SETTINGS);
		expect(presets()).toMatchObject({ activePresetId: null });
	});

	it("updates a preset from the current settings and bumps updatedAt", async () => {
		let now = 1_000;
		const { preferences, presets } = await boot({ now: () => now });
		await preferences.methods.update(LATE_NIGHT);
		await preferences.methods.savePreset({ name: "Late night" });
		now = 5_000;
		await preferences.methods.update({ textSizeStep: 3 });

		await preferences.methods.updatePreset({ id: "preset-1" });

		expect(presets().presets[0]?.updatedAt).toBe(5_000);
		expect(presets().presets[0]?.settings.textSizeStep).toBe(3);
	});

	it("renames a preset, bumps updatedAt, and refuses a name another preset uses", async () => {
		let now = 1_000;
		const { preferences, presets } = await boot({ now: () => now });
		await preferences.methods.savePreset({ name: "Late night", fallbackBackground: "dark" });
		now = 2_000;
		await preferences.methods.savePreset({ name: "Daytime", fallbackBackground: "light" });

		now = 3_000;
		await preferences.methods.renamePreset({ id: "preset-1", name: "Big print" });
		await preferences.methods.renamePreset({ id: "preset-1", name: "BIG PRINT" });

		expect(presets().presets.map(({ name }) => name)).toEqual(["BIG PRINT", "Daytime"]);
		expect(presets().presets[0]?.updatedAt).toBe(3_000);
		await expect(
			preferences.methods.renamePreset({ id: "preset-1", name: "daytime" }),
		).rejects.toThrow(/already exists/);
		await expect(preferences.methods.savePreset({ name: "Daytime" })).rejects.toThrow(
			/already exists/,
		);
		await expect(preferences.methods.savePreset({ name: "   " })).rejects.toThrow();
		await expect(preferences.methods.savePreset({ name: "x".repeat(101) })).rejects.toThrow();
	});

	it("removing the active preset falls back to the next most recently modified preset, or clears activePresetId when none remain", async () => {
		let now = 1_000;
		const { preferences, settings, presets } = await boot({ now: () => now });
		await preferences.methods.update(DAYTIME);
		await preferences.methods.savePreset({ name: "Daytime" });
		now = 2_000;
		await preferences.methods.update(LATE_NIGHT);
		await preferences.methods.savePreset({ name: "Late night" });

		await preferences.methods.removePreset({ id: "preset-2" });
		expect(presets().activePresetId).toBe("preset-1");
		expect(settings()).toEqual(DAYTIME);

		await preferences.methods.removePreset({ id: "preset-1" });
		expect(presets()).toEqual({ presets: [], activePresetId: null });
		expect(settings()).toEqual(DAYTIME);
		await expect(preferences.methods.applyPreset({ id: "preset-1" })).rejects.toThrow(/not found/);
	});

	it("refuses more than 100 presets", async () => {
		const { preferences } = await boot();
		for (let index = 0; index < 100; index++) {
			await preferences.methods.savePreset({ name: `P${index}`, fallbackBackground: "dark" });
		}

		await expect(preferences.methods.savePreset({ name: "One more" })).rejects.toThrow(/up to 100/);
	});

	it("opens with the most recently modified preset as the default on launch", async () => {
		let now = 1_000;
		const storage = createMemoryStorage("/data/kilo.work-sessions");
		const first = await boot({ storage, now: () => now });
		await first.preferences.methods.update(LATE_NIGHT);
		await first.preferences.methods.savePreset({ name: "Late night" });
		now = 2_000;
		await first.preferences.methods.update(DAYTIME);
		await first.preferences.methods.savePreset({ name: "Daytime" });
		// Now update Late night at t=3000 so Late night becomes last modified, then switch to Daytime in-session
		now = 3_000;
		await first.preferences.methods.applyPreset({ id: "preset-1" });
		await first.preferences.methods.update({ textSizeStep: 4 });
		await first.preferences.methods.updatePreset({ id: "preset-1" });
		await first.preferences.methods.applyPreset({ id: "preset-2" });

		const restarted = await boot({ storage, now: () => now });

		expect(restarted.presets().activePresetId).toBe("preset-1");
		expect(restarted.settings()).toEqual({ ...LATE_NIGHT, textSizeStep: 4 });
	});

	it("ignores corrupt stored presets", async () => {
		const storage = createMemoryStorage("/data/kilo.work-sessions");
		const first = await boot({ storage });
		await first.preferences.methods.update({ textSizeStep: 4 });
		await first.host.dispose();
		hosts.splice(0);
		storage.saved.set("reading-preferences", {
			...storage.saved.get("reading-preferences"),
			presets: [{ id: 3 }, "junk"],
			activePresetId: "gone",
		});

		const restarted = await boot({ storage });

		expect(restarted.presets()).toEqual({ presets: [], activePresetId: null });
		expect(restarted.settings().textSizeStep).toBe(4);
	});

	it("starts without writing: stored values it can't use stay on disk, and a write failure can't stop it", async () => {
		const storage = createMemoryStorage("/data/kilo.work-sessions");
		const first = await boot({ storage });
		await first.preferences.methods.update(LATE_NIGHT);
		await first.preferences.methods.savePreset({ name: "Late night" });
		await first.preferences.methods.update({ textSizeStep: 5 });
		await first.host.dispose();
		hosts.splice(0);
		const { presets } = storage.saved.get("reading-preferences") as { presets: unknown[] };
		presets.push({ id: "from-a-newer-version", name: 7 });
		const stored = structuredClone(storage.saved.get("reading-preferences"));
		const kv = storage.kv.bind(storage);
		storage.kv = (options) => ({
			...kv(options),
			set: () => {
				throw new Error("disk full");
			},
		});

		const restarted = await boot({ storage });

		expect(restarted.settings()).toEqual(LATE_NIGHT);
		expect(restarted.presets().activePresetId).toBe("preset-1");
		expect(storage.saved.get("reading-preferences")).toEqual(stored);
	});
});

describe("the daily snapshot", () => {
	it("skips the daily snapshot when its write fails, without throwing", async () => {
		const storage = createMemoryStorage("/data/kilo.work-sessions");
		const kv = storage.kv.bind(storage);
		storage.kv = (options) => {
			const store = kv(options);
			return {
				...store,
				set: (patch) => {
					if ("lastSnapshotAt" in patch) throw new Error("disk full");
					return store.set(patch);
				},
			};
		};

		const { sent } = await boot({ storage });

		expect(sent()).toEqual([]);
	});
});
