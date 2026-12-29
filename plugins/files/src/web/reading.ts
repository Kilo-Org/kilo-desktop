import { createContext, use, useSyncExternalStore } from "react";

import { formatChord, parseChord } from "@kilo-desktop/kernel";
import { useKernel } from "@kilo-desktop/kernel/web";
import {
	TOGGLE_READING_MODE_COMMAND,
	type PaneReading,
} from "@kilo-desktop/plugin-work-sessions/contracts";

/** Reading Mode for the Files pane around it; undefined where the window has none. */
export const PaneReadingContext = createContext<PaneReading | undefined>(undefined);

export const usePaneReading = () => use(PaneReadingContext);

/** The Reading Mode shortcut as one label ("⇧⌘F"). */
export function useReadingShortcut(): string | undefined {
	const { keyboard } = useKernel();
	const chord = useSyncExternalStore(
		keyboard.subscribe,
		() => keyboard.resolution().byCommand[TOGGLE_READING_MODE_COMMAND]?.[0] ?? null,
	);
	const parsed = chord ? parseChord(chord) : null;
	return parsed ? formatChord(parsed, keyboard.platform).join("") : undefined;
}
