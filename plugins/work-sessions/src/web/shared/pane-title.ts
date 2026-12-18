import { useRef, useSyncExternalStore } from "react";

import type { Pane, PaneImplementation, PaneTitleSource } from "../../contracts";
import { implementationOf, type PaneKinds } from "./pane-kinds";

/**
 * The display title of a pane: its kind's live `title` source, else its saved
 * `pane.title`. A throwing source falls back to the saved title so a broken
 * plugin can't break the tab strip.
 */
export function paneTitle(pane: Pane, implementation: PaneImplementation | undefined): string {
	if (implementation?.title) {
		try {
			const title = implementation.title.get(pane)?.trim();
			if (title) return title;
		} catch {
			return pane.title;
		}
	}
	return pane.title;
}

const EMPTY_TITLES: ReadonlyMap<string, string> = new Map();

function subscribeSources(sources: readonly PaneTitleSource[], listener: () => void): () => void {
	const unsubscribes: (() => void)[] = [];
	for (const source of sources) {
		try {
			unsubscribes.push(source.subscribe(listener));
		} catch {
			// Ignore a throwing plugin source so it cannot break the canvas.
		}
	}
	return () => {
		for (const unsubscribe of unsubscribes) {
			try {
				unsubscribe();
			} catch {
				// Ignore cleanup errors from a broken plugin source.
			}
		}
	};
}

/** Live display titles for `panes`, keyed by pane id, updated without rewriting saved panes. */
export function usePaneTitles(
	panes: readonly Pane[],
	kinds: PaneKinds,
): ReadonlyMap<string, string> {
	const sources: PaneTitleSource[] = [];
	const seen = new Set<PaneTitleSource>();
	for (const pane of panes) {
		const source = implementationOf(kinds.byKey.get(pane.kind))?.title;
		if (source && !seen.has(source)) {
			seen.add(source);
			sources.push(source);
		}
	}
	// useSyncExternalStore needs the same snapshot until a pane's display title changes.
	const cache = useRef<ReadonlyMap<string, string>>(EMPTY_TITLES);
	const subscribe = (listener: () => void) => subscribeSources(sources, listener);
	const getSnapshot = () => {
		const previous = cache.current;
		let unchanged = previous.size === panes.length;
		const entries: [string, string][] = [];
		for (const pane of panes) {
			const title = paneTitle(pane, implementationOf(kinds.byKey.get(pane.kind)));
			entries.push([pane.id, title]);
			if (unchanged && previous.get(pane.id) !== title) unchanged = false;
		}
		if (unchanged) return previous;
		const next: ReadonlyMap<string, string> = entries.length > 0 ? new Map(entries) : EMPTY_TITLES;
		cache.current = next;
		return next;
	};
	return useSyncExternalStore(subscribe, getSnapshot);
}
