import type { PluginDefinitions } from "@kilo-desktop/kernel";

/** Public surface of `kilo.work-session-desktop`. */
export const DESKTOP_PLUGIN_ID = "kilo.work-session-desktop";

/** Contribution key for the Desktop pane arrangement, persisted in `WorkSessionPanes.arrangement`. */
export const DESKTOP_ARRANGEMENT_ID = `${DESKTOP_PLUGIN_ID}/desktop`;

/** The `kernel/flag` (LaunchDarkly key) that enables Work Session Desktop mode. */
export const DESKTOP_LAYOUT_FLAG = "work-session-desktop";
export const DESKTOP_LAYOUT_FLAG_KEY = `kernel/flag:${DESKTOP_LAYOUT_FLAG}`;

/** Command IDs contributed by `kilo.work-session-desktop`. */
export const DESKTOP_COMMANDS = {
	toggle: "toggle-desktop",
} as const;

export const WORK_SESSION_DESKTOP_DEFINITIONS: PluginDefinitions = {};
