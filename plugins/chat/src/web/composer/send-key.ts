import {
	formatChord,
	hasCommandModifier,
	KernelKeybindings,
	parseChord,
	type KeyChord,
} from "@kilo-desktop/kernel";
import { useDomainObjectState, useKernel } from "@kilo-desktop/kernel/web";

import { CHAT_COMMANDS } from "../../contracts/commands";

export type SendMode = "enter" | "ctrlEnter";

/** The ⌘/Ctrl+Enter chord when the user picked it for "Send message" in Settings → Shortcuts. */
function useModifiedSendChord(): KeyChord | null {
	const override = useDomainObjectState(
		KernelKeybindings,
		(state) => state.overrides[CHAT_COMMANDS.sendMessage],
	);
	const chord = override ? parseChord(override) : null;
	return chord && hasCommandModifier(chord) ? chord : null;
}

export function useSendMode(): SendMode {
	return useModifiedSendChord() ? "ctrlEnter" : "enter";
}

/** The send key's modifier as the platform writes it ("⌘", "Ctrl"), or null for plain Enter. */
export function useSendModifierLabel(): string | null {
	const chord = useModifiedSendChord();
	const { platform } = useKernel().keyboard;
	if (!chord) return null;
	return formatChord(chord, platform)
		.slice(0, -1)
		.join(platform === "mac" ? "" : "+");
}

/** Whether an Enter press sends (or queues, steers, runs a command) in this mode. */
export function isSendEnter<Event extends KeyboardEvent>(
	event: Event | null,
	mode: SendMode | "none" | undefined,
): event is Event {
	if (!event || event.shiftKey || event.isComposing || mode === "none") return false;
	const modified = event.ctrlKey || event.metaKey;
	return mode === "ctrlEnter" ? modified : !modified;
}
