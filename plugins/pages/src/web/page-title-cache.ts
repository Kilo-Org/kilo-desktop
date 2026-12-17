/**
 * Window-scoped cache of Pages titles and external URLs keyed by
 * `${server}:${id}` (`page_id` or `project_id`).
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
 * - Keyed by `${server}:${id}` so separate Pages MCP servers (`pages`,
 *   `pagesdev`, `localpages`) never cross-pollinate titles or URLs.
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
const appliedCalls = new Map<string, string>();
const listeners = new Set<() => void>();

function cacheKey(server: string, id: string): string {
	return `${server.toLowerCase()}:${id}`;
}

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

/** Records learned page/project metadata for one MCP server and notifies subscribed rows on change. */
export function rememberPages(server: string, entries: readonly KnownPageEntry[]): void {
	if (!server) return;
	let changed = false;
	for (const entry of entries) {
		if (!entry.id) continue;
		const key = cacheKey(server, entry.id);
		const prev = store.get(key);
		const nextTitle = entry.title ?? prev?.title;
		const nextUrl = pickPreferredUrl(prev?.url, entry.url);
		if (prev && prev.title === nextTitle && prev.url === nextUrl) continue;
		if (!prev && store.size >= MAX_ENTRIES) {
			const oldest = store.keys().next().value;
			if (oldest !== undefined) store.delete(oldest);
		}
		store.set(key, { title: nextTitle, url: nextUrl });
		changed = true;
	}
	if (changed) {
		for (const listener of listeners) listener();
	}
}

export function getKnownPage(
	server: string | undefined,
	id: string | undefined,
): KnownPageInfo | undefined {
	return server && id ? store.get(cacheKey(server, id)) : undefined;
}

export function subscribeKnownPages(listener: () => void): () => void {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

/** Reactive lookup of a page or project's remembered title and URL within one MCP server. */
export function useKnownPage(
	server: string | undefined,
	id: string | undefined,
): KnownPageInfo | undefined {
	return useSyncExternalStore(
		subscribeKnownPages,
		() => getKnownPage(server, id),
		() => getKnownPage(server, id),
	);
}

/**
 * Records learned metadata for one tool call at most once per `(toolCallId,
 * payload)` so re-renders or remounts of older rows (e.g. toggling an activity
 * fold) never overwrite a newer cached title with a stale snapshot.
 */
export function rememberCallPages(
	toolCallId: string,
	server: string,
	entries: readonly KnownPageEntry[],
): void {
	if (!toolCallId || !server || entries.length === 0) return;
	const signature = `${server.toLowerCase()}:${entries
		.map((entry) => `${entry.id}\0${entry.title ?? ""}\0${entry.url ?? ""}`)
		.join("\x1f")}`;
	if (appliedCalls.get(toolCallId) === signature) return;
	if (!appliedCalls.has(toolCallId) && appliedCalls.size >= MAX_ENTRIES) {
		const oldest = appliedCalls.keys().next().value;
		if (oldest !== undefined) appliedCalls.delete(oldest);
	}
	appliedCalls.set(toolCallId, signature);
	rememberPages(server, entries);
}

/** Clears remembered entries (used by tests). */
export function clearKnownPages(): void {
	store.clear();
	appliedCalls.clear();
}
