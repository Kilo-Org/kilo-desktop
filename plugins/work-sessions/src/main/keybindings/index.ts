import { KernelKeybindings, type DomainObjectHandle, type PluginSdk } from "@kilo-desktop/kernel";

import { adoptionStore } from "../storage/stores";

const OWN = "kilo.work-sessions";

/** kilo.workbench's commands whose id changed (the rest kept theirs). */
const RENAMED_WORKBENCH_COMMANDS: Readonly<Record<string, string>> = {
	"new-session": "new-work-session",
	"new-empty-session": "new-empty-work-session",
	search: "search-work-sessions",
	"next-session": "next-work-session",
	"previous-session": "previous-work-session",
	"next-attention-session": "next-attention-work-session",
	"toggle-pin-session": "toggle-pin-work-session",
	"session-1": "work-session-1",
	"session-2": "work-session-2",
	"session-3": "work-session-3",
	"session-4": "work-session-4",
	"session-5": "work-session-5",
	"session-6": "work-session-6",
	"session-7": "work-session-7",
	"session-8": "work-session-8",
	"session-last": "work-session-last",
	"open-session": "open-work-session",
	"show-sessions-view": "show-work-sessions-view",
};

/** kilo.workbench's commands that kept their id. */
const KEPT_WORKBENCH_COMMANDS = [
	"new-pane",
	"close-pane",
	"new-group-right",
	"new-group-below",
	"next-pane",
	"previous-pane",
	"toggle-carousel",
	"pane-1",
	"pane-2",
	"pane-3",
	"pane-4",
	"pane-5",
	"pane-6",
	"pane-7",
	"pane-8",
	"pane-last",
];

const RENAMED_WORKSPACES_COMMANDS: Readonly<Record<string, string>> = {
	add: "add-workspace",
	manage: "manage-workspaces",
	edit: "edit-workspace",
	delete: "delete-workspace",
};

/**
 * Every command key of kilo.workbench and kilo.workspaces (from their last
 * manifests) → the kilo.work-sessions command that replaced it.
 */
export const LEGACY_COMMAND_KEYS: Readonly<Record<string, string>> = Object.fromEntries([
	...Object.entries(RENAMED_WORKBENCH_COMMANDS).map(([from, to]) => [
		`kilo.workbench/${from}`,
		`${OWN}/${to}`,
	]),
	...KEPT_WORKBENCH_COMMANDS.map((id) => [`kilo.workbench/${id}`, `${OWN}/${id}`]),
	...Object.entries(RENAMED_WORKSPACES_COMMANDS).map(([from, to]) => [
		`kilo.workspaces/${from}`,
		`${OWN}/${to}`,
	]),
]);

/** The reading commands kilo.chat and kilo.files each had; where both were changed, kilo.chat's wins. */
export const LEGACY_READING_COMMAND_KEYS: Readonly<Record<string, string>> = {
	"kilo.chat/toggle-focus": `${OWN}/toggle-reading-mode`,
	"kilo.files/toggle-focus": `${OWN}/toggle-reading-mode`,
};

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * Moves the shortcuts people set for commands kilo.work-sessions replaced
 * (kilo.workbench's, kilo.workspaces', and the reading commands of kilo.chat
 * and kilo.files), each set of them once: an override (a chord, or an
 * unbinding) under an old key is set on the new key unless the new key has
 * one already, and the old key is reset. Without `kernel/keybindings`
 * nothing moves and it is tried again next launch.
 */
export async function activateKeybindings(sdk: PluginSdk): Promise<void> {
	const adoption = adoptionStore(sdk);
	const keybindings = sdk.domainObjects.get(KernelKeybindings);
	if (!keybindings) return;
	try {
		if (!adoption.snapshot().keybindingsMoved) {
			await moveOverrides(keybindings, LEGACY_COMMAND_KEYS);
			adoption.set({ keybindingsMoved: true });
		}
		if (!adoption.snapshot().readingKeybindingsMoved) {
			await moveOverrides(keybindings, LEGACY_READING_COMMAND_KEYS);
			adoption.set({ readingKeybindingsMoved: true });
		}
	} catch (error) {
		sdk.logger.warn(
			`Could not move keyboard shortcuts; will try again next launch: ${errorText(error)}`,
		);
	}
}

async function moveOverrides(
	keybindings: DomainObjectHandle<typeof KernelKeybindings>,
	commands: Readonly<Record<string, string>>,
): Promise<void> {
	const { overrides } = keybindings.getState();
	const taken = new Set(Object.keys(overrides));
	for (const [legacy, command] of Object.entries(commands)) {
		if (!(legacy in overrides)) continue;
		if (!taken.has(command)) {
			// Each move sets the new key before resetting the old one, and the first failure stops the run.
			// react-doctor-disable-next-line react-doctor/async-await-in-loop
			await keybindings.methods.setOverride({ command, chord: overrides[legacy] ?? null });
			taken.add(command);
		}
		await keybindings.methods.reset({ command: legacy });
	}
}
