import { useDomainObject, useDomainObjectState } from "@kilo-desktop/kernel/web";
import {
	Notifications,
	Reading,
	ReadingPresets,
	Theme,
	type ReadingPatch,
} from "@kilo-desktop/plugin-shell/contracts";
import type { ReadingSettingName } from "@kilo-desktop/ui/components/reading/reading-control";
import {
	readingPresetSavedTitle,
	readingPresetsControl,
	type ReadingPresetsControl,
} from "@kilo-desktop/ui/components/reading/reading-presets";
import type { ReadingPresetsState } from "@kilo-desktop/ui/lib/reading/presets";
import {
	DEFAULT_READING_SETTINGS,
	type ReadingSettings,
	type ReadingSettingsPatch,
} from "@kilo-desktop/ui/lib/reading/settings";
import type { ResolvedColorScheme } from "@kilo-desktop/ui/themes/theme-tokens";

import type { WindowReading } from "./window-reading";

const selectReading = (state: ReadingSettings) => state;
const selectMode = (state: { mode: ResolvedColorScheme }) => state.mode;
const selectPresets = (state: ReadingPresetsState) => state;

export interface ReadingPreferences {
	readonly settings: ReadingSettings;
	readonly appMode: ResolvedColorScheme;
	readonly update: (patch: ReadingSettingsPatch, setting: ReadingSettingName) => void;
	/** Saved reading presets; undefined without the presets domain object. */
	readonly presets: ReadingPresetsControl | undefined;
}

/** The reading preferences and changing them, with telemetry. */
export function useReadingPreferences(reading: WindowReading): ReadingPreferences {
	const handle = useDomainObject(Reading);
	const settings = useDomainObjectState(Reading, selectReading) ?? DEFAULT_READING_SETTINGS;
	const appMode = useDomainObjectState(Theme, selectMode) ?? "dark";
	const presetsHandle = useDomainObject(ReadingPresets);
	const presetsState = useDomainObjectState(ReadingPresets, selectPresets);
	const notifications = useDomainObject(Notifications);
	const toast = (level: "error" | "success", title: string) =>
		void notifications?.methods.toast({ level, title }).catch(() => {});
	const notifyFailed = () => toast("error", "Couldn't save the reading setting");
	const update = (patch: ReadingSettingsPatch, setting: ReadingSettingName) => {
		// Reported once it's saved: a failed write changes nothing, and says so.
		void handle?.methods.update(patch as ReadingPatch).then(() => {
			reading.noteSettingChanged();
			reading.track("reading-setting-changed", {
				setting,
				value: settingValue(patch, setting),
				surface: "focus",
			});
		}, notifyFailed);
	};
	const presets =
		presetsHandle && presetsState
			? readingPresetsControl({
					state: presetsState,
					methods: presetsHandle.methods,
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
