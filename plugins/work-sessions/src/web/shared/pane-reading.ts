import type { PaneReading } from "../../contracts";

type PaneReadingFor = (workSessionId: string, paneId: string) => PaneReading;

let bound: PaneReadingFor | null = null;

/** Binds this window's Reading Mode, for the canvas to hand to its panes; returns the unbinding. */
export function bindPaneReading(paneReading: PaneReadingFor): () => void {
	bound = paneReading;
	return () => {
		if (bound === paneReading) bound = null;
	};
}

/** Reading Mode for a pane the main window's canvas shows; undefined without it. */
export function paneReadingFor(workSessionId: string, paneId: string): PaneReading | undefined {
	return bound?.(workSessionId, paneId);
}
