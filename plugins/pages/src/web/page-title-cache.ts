/**
 * Window-scoped cache of Pages titles and external URLs keyed by `page_id` or
 * `project_id`.
 *
 * Ownership & rationale: Pages mutation responses (`edit_page`,
 * `read_page_changes`, `manage_page_comment`, `move_page`, `read_asset`)
 * return `page_id` and `url` without repeating `title`, while earlier calls in
 * the same session (`read_page`, `create_page`, `list_pages`, `search_pages`)
 * include both. Passively remembering entries here lets mutation rows show the
 * page's human title and subscribe via `useSyncExternalStore` so rows mounted
 * before a title-bearing sibling still resolve once it mounts.
 *
 * Invariants:
 * - Bounded to `MAX_ENTRIES` (oldest evicted first) so long-running windows
 *   never accumulate unbounded memory.
 * - Merging never drops an already-known `title` or replaces a slugged URL
 *   (`/p/<id>/<slug>`) with a bare one (`/p/<id>`).
 * - Listeners fire only when a stored entry actually changes.
 */
import { useSyncExternalStore } from "react";

import type { KnownPageEntry } from "./page-call";

export interface KnownPageInfo {
	readonly title?: string | undefined;
	readonly url?: string | undefined;
}

const MAX_ENTRIES = 500;
const store = new Map<string, KnownPageInfo>();
const listeners = new Set<() => void>();

export function pickPreferredUrl(
	existing: string | undefined,
	incoming: string | undefined,
): string | undefined {
	if (!incoming) return existing;
	if (!existing) return incoming;
	// Keep the slugged URL (`/p/<id>/<slug>`) over a bare `/p/<id>` URL on the same path prefix.
	if (existing.startsWith(`${incoming}/`)) return existing;
	return incoming;
}

/** Records learned page/project metadata and notifies subscribed rows on any change. */
export function rememberPages(entries: readonly KnownPageEntry[]): void {
	let changed = false;
	for (const entry of entries) {
		if (!entry.id) continue;
		const prev = store.get(entry.id);
		const nextTitle = entry.title ?? prev?.title;
		const nextUrl = pickPreferredUrl(prev?.url, entry.url);
		if (prev && prev.title === nextTitle && prev.url === nextUrl) continue;
		if (!prev && store.size >= MAX_ENTRIES) {
			const oldest = store.keys().next().value;
			if (oldest !== undefined) store.delete(oldest);
		}
		store.set(entry.id, { title: nextTitle, url: nextUrl });
		changed = true;
	}
	if (changed) {
		for (const listener of listeners) listener();
	}
}

export function getKnownPage(id: string | undefined): KnownPageInfo | undefined {
	return id ? store.get(id) : undefined;
}

export function subscribeKnownPages(listener: () => void): () => void {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

/** Reactive lookup of a page or project's remembered title and URL. */
export function useKnownPage(id: string | undefined): KnownPageInfo | undefined {
	return useSyncExternalStore(
		subscribeKnownPages,
		() => getKnownPage(id),
		() => getKnownPage(id),
	);
}

/** Clears remembered entries (used by tests). */
export function clearKnownPages(): void {
	store.clear();
}
