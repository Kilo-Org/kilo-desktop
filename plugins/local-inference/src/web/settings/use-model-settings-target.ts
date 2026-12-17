import { useEffect, useRef } from "react";

import { useDomainObjectState, useKernel } from "@kilo-desktop/kernel/web";
import { Navigation } from "@kilo-desktop/plugin-shell/contracts";
import { scrollIntoNearestView } from "@kilo-desktop/ui/lib/scroll-into-view";

import { codingToolsSettingKey, parseCodingToolsSettingKey } from "../../contracts/index";

/**
 * The model whose "Coding tools and instructions" switch Settings was opened
 * to (`?setting=<codingToolsSettingKey>` on the window's route), or null. The
 * shell drops the parameter once the switch is reached, so it is only read.
 */
export function useModelSettingsTarget(): string | null {
	const windowId = useKernel().window.id;
	const setting = useDomainObjectState(
		Navigation,
		(state) => state.windows[windowId]?.search["setting"],
	);
	return parseCodingToolsSettingKey(setting);
}

const FOCUSABLE = "button:not(:disabled), input:not(:disabled)";

/**
 * The shell waits only a few seconds for a deep-linked row, and the model list
 * can take longer (catalog metadata comes over the network). A target that
 * arrives while the list is loading is remembered here; if the shell has given
 * up on it by the time the list renders, its switch is scrolled to and focused
 * here. While the shell still holds the target, its own row handling does it.
 */
export function useRevealLateModelTarget(targetModelId: string | null, loading: boolean): void {
	const pending = useRef<string | null>(null);
	useEffect(() => {
		if (loading && targetModelId !== null) pending.current = targetModelId;
	}, [loading, targetModelId]);
	useEffect(() => {
		const modelId = pending.current;
		if (loading || modelId === null) return;
		pending.current = null;
		if (targetModelId === modelId) return;
		const row = document.querySelector(
			`[data-setting="${CSS.escape(codingToolsSettingKey(modelId))}"]`,
		);
		if (!row) return;
		scrollIntoNearestView(row, { block: "center" });
		row.querySelector<HTMLElement>(FOCUSABLE)?.focus({ preventScroll: true });
	}, [loading, targetModelId]);
}
