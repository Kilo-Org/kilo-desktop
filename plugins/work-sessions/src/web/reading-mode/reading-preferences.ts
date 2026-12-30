import { useDomainObject, useDomainObjectState } from "@kilo-desktop/kernel/web";
import { Notifications, Theme } from "@kilo-desktop/plugin-shell/contracts";
import type { ReadingSettingName } from "@kilo-desktop/ui/components/reading/reading-control";
import {
	readingPresetSavedTitle,
	readingPresetsControl,
	type ReadingPresetsControl,
} from "@kilo-desktop/ui/components/reading/reading-presets";
import {
	DEFAULT_READING_SETTINGS,
	type ReadingSettings,
	type ReadingSettingsPatch,
} from "@kilo-desktop/ui/lib/reading/settings";
import type { ResolvedColorScheme } from "@kilo-desktop/ui/themes/theme-tokens";

import {
	ReadingPreferences,
	type ReadingPreferencesPatch,
	type ReadingPreferencesState,
} from "../../contracts";
import type { WindowReading } from "./window-reading";

const selectPreferences = (state: ReadingPreferencesState) => state;
const selectMode = (state: { mode: ResolvedColorScheme }) => state.mode;

export interface ReadingLook {
	readonly settings: ReadingSettings;
	readonly appMode: ResolvedColorScheme;
	readonly update: (patch: ReadingSettingsPatch, setting: ReadingSettingName) => void;
	/** Saved reading presets; undefined without main's reading preferences. */
	readonly presets: ReadingPresetsControl | undefined;
}

/** The reading preferences and changing them, with telemetry. */
export function useReadingPreferences(reading: WindowReading): ReadingLook {
	const handle = useDomainObject(ReadingPreferences);
	const preferences = useDomainObjectState(ReadingPreferences, selectPreferences);
	const settings = preferences?.settings ?? DEFAULT_READING_SETTINGS;
	const appMode = useDomainObjectState(Theme, selectMode) ?? "dark";
	const notifications = useDomainObject(Notifications);
	const toast = (level: "error" | "success", title: string) =>
		void notifications?.methods.toast({ level, title }).catch(() => {});
	const notifyFailed = () => toast("error", "Couldn't save the reading setting");
	const update = (patch: ReadingSettingsPatch, setting: ReadingSettingName) => {
		// Reported once it's saved: a failed write changes nothing, and says so.
		void handle?.methods.update(patch as ReadingPreferencesPatch).then(() => {
			reading.noteSettingChanged();
			reading.track("reading-setting-changed", {
				setting,
				value: settingValue(patch, setting),
				surface: "focus",
			});
		}, notifyFailed);
	};
	const presets =
		handle && preferences
			? readingPresetsControl({
					state: { presets: preferences.presets, activeId: preferences.activePresetId },
					methods: {
						save: handle.methods.savePreset,
						apply: handle.methods.applyPreset,
						update: handle.methods.updatePreset,
						rename: handle.methods.renamePreset,
						remove: handle.methods.removePreset,
					},
					live: settings,
					appMode,
					onSaved: (preset) => toast("success", readingPresetSavedTitle(preset)),
					onFailed: notifyFailed,
				})
			: undefined;
	return { settings, appMode, update, presets };
}

function settingValue(
	patch: ReadingSettingsPatch,
	setting: ReadingSettingName,
): string | number | boolean | null {
	switch (setting) {
		case "background":
			return patch.background ?? null;
		case "dimming":
			return patch.dimOtherParagraphs ?? null;
		case "font":
			return patch.font ?? null;
		case "text-size":
			return patch.textSizeStep ?? null;
		case "line-spacing":
			return patch.lineSpacing ?? null;
		case "column-width":
			return patch.columnWidth ?? null;
		default:
			return null;
	}
}
