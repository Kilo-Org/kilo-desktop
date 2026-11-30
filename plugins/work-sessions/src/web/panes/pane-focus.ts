import { useSyncExternalStore } from "react";

/** A window-local request for one pane in a work session to take keyboard focus. */
export interface PaneFocusRequest {
	readonly paneId: string;
	readonly nonce: number;
}

/*
 * Window-local focus requests per work session. Clicking a pane tab, switching
 * tabs by shortcut, or launching a pane records a fresh nonce for that pane;
 * SessionCanvas passes it through PaneProps.focusRequest so any pane kind can
 * focus its primary input without special-casing in the canvas.
 */

let nextNonce = 0;
const requests = new Map<string, PaneFocusRequest>();
const listeners = new Set<() => void>();

export function requestPaneFocus(workSessionId: string, paneId: string): void {
	nextNonce += 1;
	requests.set(workSessionId, { paneId, nonce: nextNonce });
	for (const listener of listeners) listener();
}

function subscribe(onChange: () => void): () => void {
	listeners.add(onChange);
	return () => listeners.delete(onChange);
}

/** The latest pane focus request for `workSessionId`, if any. */
export function usePaneFocusRequest(workSessionId: string): PaneFocusRequest | undefined {
	return useSyncExternalStore(
		subscribe,
		() => requests.get(workSessionId),
		() => undefined,
	);
}
