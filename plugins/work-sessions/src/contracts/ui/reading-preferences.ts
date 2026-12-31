import { z } from "zod";

import { defineDomainObject, method } from "@kilo-desktop/kernel";
import {
	READING_PRESET_ID_MAX,
	READING_PRESET_LIMIT,
	READING_PRESET_NAME_MAX,
	type ReadingPreset,
} from "@kilo-desktop/ui/lib/reading/presets";
import {
	COLUMN_WIDTHS,
	LINE_SPACINGS,
	READING_BACKGROUNDS,
	READING_FONTS,
	TEXT_SIZE_STEP_RANGE,
	type ReadingSettings,
} from "@kilo-desktop/ui/lib/reading/settings";

const nothing = z.undefined();

const settingFields = z.object({
	/** Light, Sepia or Dark; null follows the app's current dark/light setting. */
	background: z.enum(READING_BACKGROUNDS).nullable(),
	dimOtherParagraphs: z.boolean(),
	font: z.enum(READING_FONTS),
	textSizeStep: z.number().int().min(TEXT_SIZE_STEP_RANGE.min).max(TEXT_SIZE_STEP_RANGE.max),
	lineSpacing: z.union(LINE_SPACINGS.map((step) => z.literal(step))),
	columnWidth: z.union(COLUMN_WIDTHS.map((step) => z.literal(step))),
});
export const readingSettingsSchema = settingFields as unknown as z.ZodType<ReadingSettings>;
export const readingSettingsPatchSchema = settingFields.partial();
export type ReadingPreferencesPatch = z.output<typeof readingSettingsPatchSchema>;

const presetId = z.string().min(1).max(READING_PRESET_ID_MAX);
const presetName = z.string().trim().min(1).max(READING_PRESET_NAME_MAX);
const presetInput = z.object({ id: presetId });

export const readingPresetSchema = z.object({
	id: presetId,
	name: presetName,
	settings: readingSettingsSchema,
	/** When it was saved, updated or renamed (ms). */
	updatedAt: z.number().int().min(0),
}) as unknown as z.ZodType<ReadingPreset>;

export const readingPreferencesStateSchema = z.object({
	/** What Reading Mode looks like now. */
	settings: readingSettingsSchema,
	/** Settings saved under a name. */
	presets: z.array(readingPresetSchema).max(READING_PRESET_LIMIT),
	/** The preset last applied, saved or updated; `settings` may have moved on from it. */
	activePresetId: presetId.nullable(),
});
export type ReadingPreferencesState = z.output<typeof readingPreferencesStateSchema>;

/**
 * How the person likes Reading Mode to look: its settings, and presets of
 * them. Saved on this device and shared by every window. Kilo opens with the
 * most recently modified preset, if there is one.
 */
export const ReadingPreferences = defineDomainObject({
	id: "kilo.work-sessions/reading-preferences",
	home: "main",
	description: "How the person likes Reading Mode to look: its settings and saved presets.",
	state: readingPreferencesStateSchema,
	methods: {
		update: method(readingSettingsPatchSchema, nothing),
		/**
		 * Saves the settings as a new preset, which becomes the active one. A
		 * background that follows the app is fixed to `fallbackBackground` first.
		 */
		savePreset: method(
			z.object({
				name: presetName,
				fallbackBackground: z.enum(["light", "dark"]).optional(),
			}),
			readingPresetSchema,
		),
		/** Replaces the settings with the preset's; null with the standard ones, leaving none active. */
		applyPreset: method(z.object({ id: presetId.nullable() }), nothing),
		/** Overwrites the preset with the settings. */
		updatePreset: method(presetInput, nothing),
		renamePreset: method(z.object({ id: presetId, name: presetName }), nothing),
		/** Removing the active preset applies the most recently modified one left. */
		removePreset: method(presetInput, nothing),
	},
});
