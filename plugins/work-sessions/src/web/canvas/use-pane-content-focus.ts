import { useEffect, useRef, type RefObject } from "react";

import { PANE_FOCUS_TARGET_ATTRIBUTE } from "../../contracts";

/** How long a selected pane has to produce a focusable target before the request lapses. */
const FOCUS_REQUEST_TIMEOUT_MS = 2_000;

export const PANE_CONTENT_ATTRIBUTE = "data-pane-content";

function focusPaneTarget(canvas: HTMLElement, paneId: string): boolean {
	const panel = canvas.querySelector(`[${PANE_CONTENT_ATTRIBUTE}="${CSS.escape(paneId)}"]`);
	const target = panel?.querySelector<HTMLElement>(`[${PANE_FOCUS_TARGET_ATTRIBUTE}]`);
	if (!target) return false;
	target.focus({ preventScroll: true });
	return canvas.ownerDocument.activeElement === target;
}

/* Selecting a tab hands keyboard focus to the element its pane marks with
 * `paneFocusTarget`, so the canvas needs no knowledge of any pane kind. The
 * target is rarely focusable at the click: its panel unhides on the next
 * render, and a kind without keepAlive mounts its content only once shown,
 * possibly later still. So a request stays pending, retried on canvas DOM
 * changes, until the target takes focus, the person moves focus somewhere
 * else, the next request replaces it, or it times out. The canvas owns the
 * observer and timer and releases them with the request or on unmount.
 */
export function usePaneContentFocus(
	canvasRef: RefObject<HTMLElement | null>,
): (paneId: string) => void {
	const cancelRef = useRef<(() => void) | null>(null);

	useEffect(() => () => cancelRef.current?.(), []);

	return (paneId: string) => {
		cancelRef.current?.();
		const canvas = canvasRef.current;
		const document = canvas?.ownerDocument;
		const hostWindow = document?.defaultView;
		if (!canvas || !document || !hostWindow) return;
		const origin = document.activeElement;
		const observer = new MutationObserver(() => attempt());
		const timer = hostWindow.setTimeout(() => cancel(), FOCUS_REQUEST_TIMEOUT_MS);
		const cancel = () => {
			observer.disconnect();
			hostWindow.clearTimeout(timer);
			if (cancelRef.current === cancel) cancelRef.current = null;
		};
		const attempt = () => {
			const focused = document.activeElement;
			if (focused !== origin && focused !== document.body) cancel();
			else if (focusPaneTarget(canvas, paneId)) cancel();
		};
		cancelRef.current = cancel;
		observer.observe(canvas, {
			subtree: true,
			childList: true,
			attributes: true,
			attributeFilter: ["hidden", PANE_FOCUS_TARGET_ATTRIBUTE],
		});
		attempt();
	};
}
