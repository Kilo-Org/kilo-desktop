/*
 * What a window remembers across launches: only the list's workspace focus.
 * The open work session and work sessions view are not remembered, so every
 * launch starts on the New Session page.
 */

/** The key and its `{ focus }` value predate `work-session-navigation`; renaming them would lose what is saved. */
export const savedFocusKey = (windowId: string) => `kilo.work-sessions.window:${windowId}`;
/** Where kilo.workbench, which this replaced, remembered it. */
const legacyFocusKey = (windowId: string) => `kilo.workbench.navigator:${windowId}`;
/** Origin's session list view, whose workspace filter a first run adopts. */
const ORIGIN_LIST_VIEW_KEY = "kilo-ui.session-list-view:v1";

const text = (value: unknown) => (typeof value === "string" ? value : null);

function readJson(key: string): Record<string, unknown> | null {
	const raw = localStorage.getItem(key);
	if (raw === null) return null;
	const parsed: unknown = JSON.parse(raw);
	return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
}

/**
 * A window's saved workspace focus. A first run takes kilo.workbench's, else
 * (with `adoptOrigin`) origin's session-list workspace filter.
 */
export function readSavedFocus(windowId: string, adoptOrigin = true): string | null {
	try {
		const saved = readJson(savedFocusKey(windowId)) ?? readJson(legacyFocusKey(windowId));
		if (saved) return text(saved.focus);
		if (!adoptOrigin) return null;
		return text(readJson(ORIGIN_LIST_VIEW_KEY)?.focus) || null;
	} catch {
		return null;
	}
}

export function writeSavedFocus(windowId: string, focus: string | null): void {
	try {
		localStorage.setItem(savedFocusKey(windowId), JSON.stringify({ focus }));
	} catch {
		// The window keeps its state in memory when storage is unavailable.
	}
}
