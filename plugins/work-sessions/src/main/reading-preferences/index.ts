import {
	KernelDataCollection,
	KernelError,
	type DomainObjectContext,
	type DomainObjectProvider,
	type PluginSdk,
} from "@kilo-desktop/kernel";
import {
	READING_PRESET_LIMIT,
	latestModifiedPreset,
	normalizeReadingPresets,
	presetNameTaken,
	type ReadingPreset,
} from "@kilo-desktop/ui/lib/reading/presets";
import {
	DEFAULT_READING_SETTINGS,
	isDefaultReadingSettings,
	normalizeReadingSettings,
	type ReadingSettings,
} from "@kilo-desktop/ui/lib/reading/settings";

import { ReadingPreferences, type ReadingPreferencesState } from "../../contracts";
import { readingPreferencesStore, type PersistedReadingPreferences } from "../storage/stores";
import { track } from "../telemetry";

export interface ReadingPreferencesOptions {
	readonly now?: () => number;
	readonly createPresetId?: () => string;
}

const DAY_MS = 24 * 60 * 60_000;
const SNAPSHOT_CHECK_MS = 60 * 60_000;

/**
 * The `kilo.work-sessions/reading-preferences` domain object, saved in kv.
 *
 * - Kilo opens with the most recently modified preset, if any, in place of
 *   the saved settings. That is only in memory: starting never writes, so
 *   stored values it can't use stay on disk and a full disk can't stop it.
 * - Preset names are unique regardless of case; a taken name or one preset
 *   too many is refused with a VALIDATION error.
 * - Sends the daily "Reading Preferences Snapshot": once per 24 hours, only
 *   while data collection allows it (checked on start, when consent changes
 *   and hourly).
 */
export function activateReadingPreferences(
	sdk: PluginSdk,
	{ now = Date.now, createPresetId = () => crypto.randomUUID() }: ReadingPreferencesOptions = {},
): void {
	const store = readingPreferencesStore(sdk);
	const save = (patch: Partial<ReadingPreferencesState>) => {
		const next = { ...provider.state, ...patch };
		store.set(next);
		provider.setState(next);
	};
	const modifiedAt = () => Math.max(0, Math.floor(now()));
	/** The settings as a preset keeps them: with a background of their own. */
	const settingsWithBackground = (fallback: "light" | "dark" | "sepia"): ReadingSettings => {
		const { settings } = provider.state;
		return { ...settings, background: settings.background ?? fallback };
	};

	const provider: DomainObjectProvider<typeof ReadingPreferences> = sdk.domainObjects.provide(
		ReadingPreferences,
		(ctx) => ({
			initialState: launchState(store.snapshot()),
			methods: {
				update: (patch) => {
					const defined = Object.fromEntries(
						Object.entries(patch).filter(([, value]) => value !== undefined),
					);
					save({ settings: normalizeReadingSettings({ ...provider.state.settings, ...defined }) });
				},
				savePreset: ({ name, fallbackBackground = "dark" }) => {
					const { presets } = provider.state;
					if (presets.length >= READING_PRESET_LIMIT) {
						throw new KernelError(
							"VALIDATION",
							`You can save up to ${READING_PRESET_LIMIT} reading presets.`,
						);
					}
					requireFreeName(presets, name);
					const settings = settingsWithBackground(fallbackBackground);
					const preset = { id: createPresetId(), name, settings, updatedAt: modifiedAt() };
					save({ settings, presets: [...presets, preset], activePresetId: preset.id });
					return preset;
				},
				applyPreset: ({ id }) => {
					const settings =
						id === null
							? DEFAULT_READING_SETTINGS
							: requirePreset(provider.state.presets, id).settings;
					save({ settings, activePresetId: id });
				},
				updatePreset: ({ id }) => {
					const { presets } = provider.state;
					const existing = requirePreset(presets, id);
					const settings = settingsWithBackground(existing.settings.background ?? "dark");
					save({
						settings,
						presets: withPreset(presets, { ...existing, settings, updatedAt: modifiedAt() }),
						activePresetId: id,
					});
				},
				renamePreset: ({ id, name }) => {
					const { presets } = provider.state;
					const existing = requirePreset(presets, id);
					requireFreeName(presets, name, id);
					save({ presets: withPreset(presets, { ...existing, name, updatedAt: modifiedAt() }) });
				},
				removePreset: ({ id }) => {
					const { presets, activePresetId } = provider.state;
					requirePreset(presets, id);
					const remaining = presets.filter((preset) => preset.id !== id);
					if (activePresetId !== id) {
						save({ presets: remaining });
						return;
					}
					const next = latestModifiedPreset(remaining);
					save({
						presets: remaining,
						activePresetId: next?.id ?? null,
						...(next ? { settings: next.settings } : {}),
					});
				},
			},
			start: () => sendDailySnapshot(sdk, ctx, store, now),
		}),
	);
}

function sendDailySnapshot(
	sdk: PluginSdk,
	ctx: DomainObjectContext<typeof ReadingPreferences>,
	store: ReturnType<typeof readingPreferencesStore>,
	now: () => number,
): void {
	const snapshot = () => {
		if (!ctx.domainObjects.get(KernelDataCollection)?.getState().allowed) return;
		const last = store.get("lastSnapshotAt");
		if (last !== null && now() - last < DAY_MS) return;
		// Best-effort reporting: a failed write (a full or read-only disk) must
		// not surface from a consent subscription or the timer.
		try {
			store.set({ lastSnapshotAt: now() });
		} catch {
			return;
		}
		const { settings } = ctx.state;
		track(sdk, "reading-preferences-snapshot", {
			background: settings.background ?? "auto",
			dimOtherParagraphs: settings.dimOtherParagraphs,
			font: settings.font,
			textSizeStep: settings.textSizeStep,
			lineSpacing: settings.lineSpacing,
			columnWidth: settings.columnWidth,
			isDefault: isDefaultReadingSettings(settings),
		});
	};
	let stopConsent: (() => void) | undefined;
	ctx.domainObjects.track(KernelDataCollection, {
		added: (collection) => {
			stopConsent = collection.subscribe(snapshot);
			snapshot();
		},
		removed: () => {
			stopConsent?.();
			stopConsent = undefined;
		},
	});
	const timer = setInterval(snapshot, SNAPSHOT_CHECK_MS);
	ctx.onDispose(() => {
		clearInterval(timer);
		stopConsent?.();
	});
}

function launchState(stored: PersistedReadingPreferences): ReadingPreferencesState {
	const { presets } = normalizeReadingPresets({ presets: stored.presets });
	const preferred = latestModifiedPreset(presets);
	return {
		settings: preferred?.settings ?? normalizeReadingSettings(stored.settings),
		presets: [...presets],
		activePresetId: preferred?.id ?? null,
	};
}

const withPreset = (presets: readonly ReadingPreset[], changed: ReadingPreset): ReadingPreset[] =>
	presets.map((preset) => (preset.id === changed.id ? changed : preset));

function requirePreset(presets: readonly ReadingPreset[], id: string): ReadingPreset {
	const preset = presets.find((entry) => entry.id === id);
	if (!preset) throw new KernelError("NOT_FOUND", "Reading preset not found.");
	return preset;
}

function requireFreeName(presets: readonly ReadingPreset[], name: string, exceptId?: string): void {
	if (presetNameTaken(presets, name, exceptId)) {
		throw new KernelError("VALIDATION", `A reading preset named "${name.trim()}" already exists.`);
	}
}
