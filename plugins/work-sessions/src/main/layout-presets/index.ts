import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";

import { KernelError, type PluginSdk } from "@kilo-desktop/kernel";

import { ARRANGEMENTS } from "../../contracts/model/panes";
import {
	LayoutPresets,
	layoutPresetSchema,
	type LayoutPreset,
	type LayoutPresetsState,
} from "../../contracts/ui/layout-presets";
import { layoutPresetsStore } from "../storage/stores";
import { readLegacyLayouts } from "./legacy-layouts";

export interface LayoutPresetsOptions {
	/** Origin's saved presets (`layout-presets.json`), read once. */
	readonly originLayouts?: string;
	readonly createId?: () => string;
}

const RETRY = Symbol("retry");

const MAX_PRESETS = 100;

const KNOWN_ARRANGEMENTS: ReadonlySet<string> = new Set(ARRANGEMENTS);

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Origin's presets after the ones saved here (an import retried on a later
 * launch must not undo them): a preset here keeps its id, and so does the
 * default chosen here.
 */
function underCurrent(current: LayoutPresetsState, origin: LayoutPresetsState): LayoutPresetsState {
	const ids = new Set(current.presets.map((preset) => preset.id));
	const presets = [
		...current.presets,
		...origin.presets.filter((preset) => !ids.has(preset.id)),
	].slice(0, MAX_PRESETS);
	const originDefault = presets.some((preset) => preset.id === origin.defaultPresetId)
		? origin.defaultPresetId
		: null;
	return { presets, defaultPresetId: current.defaultPresetId ?? originDefault };
}

interface StoredLayoutPresets {
	readonly state: LayoutPresetsState;
	/**
	 * Raw persisted entries for presets loaded from disk, keyed by id, so
	 * mutating an unrelated preset preserves future-version fields (such as an
	 * optional arrangement and its `arrangementData`) untouched on disk.
	 */
	readonly rawById: Map<string, unknown>;
}

/**
 * Reads persisted layout presets item by item so an unknown arrangement,
 * extra future fields, or a corrupted preset never prevents activation or
 * breaks later edits.
 */
export function readStoredLayoutPresets(
	raw: unknown,
	warn: (message: string) => void = () => {},
): StoredLayoutPresets {
	const record = isRecord(raw) ? raw : {};
	const rawPresets = Array.isArray(record.presets) ? record.presets : null;
	if (rawPresets === null && record.presets !== undefined) {
		warn("Ignored malformed layout presets list in storage.");
	}

	const presets: LayoutPreset[] = [];
	const rawById = new Map<string, unknown>();
	let truncated = 0;

	for (const entry of rawPresets ?? []) {
		const parsed = parseStoredPreset(entry, warn);
		if (!parsed) continue;
		if (rawById.has(parsed.id)) {
			warn(`Skipped duplicate layout preset "${parsed.id}" in storage.`);
			continue;
		}
		if (presets.length >= MAX_PRESETS) {
			truncated += 1;
			continue;
		}
		presets.push(parsed);
		rawById.set(parsed.id, entry);
	}
	if (truncated > 0) {
		warn(`Ignored ${truncated} layout preset(s) past the ${MAX_PRESETS}-preset limit.`);
	}

	const rawDefault = record.defaultPresetId;
	const trimmedDefault = typeof rawDefault === "string" ? rawDefault.trim() : "";
	const defaultPresetId = trimmedDefault && rawById.has(trimmedDefault) ? trimmedDefault : null;
	if (rawDefault !== null && rawDefault !== undefined && defaultPresetId === null) {
		warn(
			`Cleared defaultPresetId ${JSON.stringify(rawDefault)} because no valid layout preset matches it.`,
		);
	}

	return { state: { presets, defaultPresetId }, rawById };
}

function parseStoredPreset(entry: unknown, warn: (message: string) => void): LayoutPreset | null {
	const direct = layoutPresetSchema.safeParse(entry);
	if (direct.success) return direct.data;

	if (
		isRecord(entry) &&
		isRecord(entry.template) &&
		typeof entry.template.arrangement === "string" &&
		!KNOWN_ARRANGEMENTS.has(entry.template.arrangement)
	) {
		const fallback = layoutPresetSchema.safeParse({
			...entry,
			template: { ...entry.template, arrangement: "tiles" },
		});
		if (fallback.success) {
			warn(
				`Layout preset "${fallback.data.id}" has unknown arrangement ${JSON.stringify(entry.template.arrangement)}; falling back to "tiles".`,
			);
			return fallback.data;
		}
	}

	const label = isRecord(entry) && typeof entry.id === "string" ? ` "${entry.id}"` : "";
	warn(`Skipped invalid layout preset${label} in storage.`);
	return null;
}

function persistedPresets(
	presets: readonly LayoutPreset[],
	rawById: ReadonlyMap<string, unknown>,
): LayoutPreset[] {
	return presets.map((preset) => (rawById.get(preset.id) ?? preset) as LayoutPreset);
}

/**
 * Saved layout presets in kv, shared by every window. Origin's presets are
 * adopted once, their slot types mapped to pane kinds, after any saved here;
 * a preset whose kinds aren't installed applies what it can. Applying a
 * preset is the canvas's job, so it is reported from the renderer.
 */
export async function activateLayoutPresets(
	sdk: PluginSdk,
	options: LayoutPresetsOptions = {},
): Promise<void> {
	const createId = options.createId ?? randomUUID;
	const store = layoutPresetsStore(sdk);
	const initialRaw = store.snapshot();
	let { state: currentState, rawById } = readStoredLayoutPresets(initialRaw, (message) =>
		sdk.logger.warn(message),
	);

	if (initialRaw.importedFromOrigin !== true) {
		const origin = options.originLayouts ? await readOrigin(options.originLayouts) : null;
		if (origin !== RETRY) {
			if (origin) {
				currentState = underCurrent(currentState, origin);
				store.set({
					presets: persistedPresets(currentState.presets, rawById),
					defaultPresetId: currentState.defaultPresetId,
					importedFromOrigin: true,
				});
			} else {
				store.set({ importedFromOrigin: true });
			}
		}
	}

	const layouts = sdk.domainObjects.provide(LayoutPresets, () => ({
		initialState: currentState,
		methods: {
			save: ({ id, name, template, makeDefault }) => {
				const current = layouts.state;
				if (id !== undefined) requirePreset(current, id);
				if (id === undefined && current.presets.length >= MAX_PRESETS) {
					throw new KernelError("VALIDATION", "You can save up to 100 layouts.");
				}
				const preset = { id: id ?? createId(), name, template };
				write(
					{
						presets:
							id === undefined
								? [...current.presets, preset]
								: current.presets.map((entry) => (entry.id === id ? preset : entry)),
						defaultPresetId: makeDefault ? preset.id : current.defaultPresetId,
					},
					{ deleteId: preset.id },
				);
				return preset;
			},
			rename: ({ id, name }) => {
				const current = layouts.state;
				requirePreset(current, id);
				write(
					{
						...current,
						presets: current.presets.map((preset) =>
							preset.id === id ? { ...preset, name } : preset,
						),
					},
					{ rename: { id, name } },
				);
			},
			remove: ({ id }) => {
				const current = layouts.state;
				requirePreset(current, id);
				write(
					{
						presets: current.presets.filter((preset) => preset.id !== id),
						defaultPresetId: current.defaultPresetId === id ? null : current.defaultPresetId,
					},
					{ deleteId: id },
				);
			},
			setDefault: ({ id }) => {
				const current = layouts.state;
				if (id !== null) requirePreset(current, id);
				write({ ...current, defaultPresetId: id });
			},
		},
	}));

	function write(
		next: LayoutPresetsState,
		rawChange?: {
			readonly deleteId?: string;
			readonly rename?: { readonly id: string; readonly name: string };
		},
	): void {
		const nextRaw = new Map(rawById);
		if (rawChange?.deleteId !== undefined) nextRaw.delete(rawChange.deleteId);
		if (rawChange?.rename) {
			const existing = nextRaw.get(rawChange.rename.id);
			if (isRecord(existing)) {
				nextRaw.set(rawChange.rename.id, { ...existing, name: rawChange.rename.name });
			}
		}
		store.set({
			presets: persistedPresets(next.presets, nextRaw),
			defaultPresetId: next.defaultPresetId,
		});
		rawById = nextRaw;
		layouts.setState(next);
	}
	function requirePreset(state: LayoutPresetsState, id: string): void {
		if (!state.presets.some((preset) => preset.id === id)) {
			throw new KernelError("NOT_FOUND", "Layout not found.");
		}
	}
	/** A missing or unusable file counts as nothing to adopt; a read that fails is retried next launch. */
	async function readOrigin(file: string): Promise<LayoutPresetsState | null | typeof RETRY> {
		let raw: string;
		try {
			raw = await readFile(file, "utf8");
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
			sdk.logger.warn("Could not read origin's layout presets; will try again next launch", error);
			return RETRY;
		}
		try {
			return readLegacyLayouts(JSON.parse(raw));
		} catch (error) {
			sdk.logger.warn("Origin's layout presets are unreadable", error);
			return null;
		}
	}
}
