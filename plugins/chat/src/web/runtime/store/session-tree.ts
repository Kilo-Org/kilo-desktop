import type { ChatStore } from "./chat-store";
import type { ChatSession } from "./types";

/**
 * A stored session with the loaded subagent sessions below it, for readers
 * that span a chat's whole family (pending prompts, subagent activity, model
 * usage). Built from the window's `ChatStore` when read and cached per store,
 * so a tree keeps its identity until its session or a session below it
 * changes.
 */
export interface SessionTree {
	readonly session: ChatSession;
	/** The loaded sessions the session's subagent calls run in, in transcript order. */
	readonly children: readonly SessionTree[];
}

const treeCaches = new WeakMap<ChatStore, Map<string, SessionTree>>();

const sameTrees = (left: readonly SessionTree[], right: readonly SessionTree[]) =>
	left.length === right.length && left.every((tree, index) => tree === right[index]);

/** The session and the loaded sessions below it; undefined when the session isn't loaded. */
export function sessionTreeOf(
	store: ChatStore,
	sessionId: string,
	ancestors: ReadonlySet<string> = new Set(),
): SessionTree | undefined {
	const session = store.getSession(sessionId);
	if (!session) return undefined;
	let cache = treeCaches.get(store);
	if (!cache) {
		cache = new Map();
		treeCaches.set(store, cache);
	}
	const below = new Set([...ancestors, sessionId]);
	const children = session.childSessionIds.flatMap((childId) => {
		if (below.has(childId)) return [];
		const child = sessionTreeOf(store, childId, below);
		return child ? [child] : [];
	});
	const cached = cache.get(sessionId);
	if (cached?.session === session && sameTrees(cached.children, children)) return cached;
	const tree: SessionTree = {
		session,
		children: cached && sameTrees(cached.children, children) ? cached.children : children,
	};
	cache.set(sessionId, tree);
	return tree;
}

export interface SessionTreeEntry {
	readonly tree: SessionTree;
	readonly parent: SessionTree | undefined;
}

/** Depth-first walk over a session and every (nested) subagent session below it. */
export function* walkSessionTree(root: SessionTree): Generator<SessionTreeEntry> {
	const seen = new Set<string>();
	const stack: SessionTreeEntry[] = [{ tree: root, parent: undefined }];
	while (stack.length > 0) {
		const entry = stack.pop()!;
		if (seen.has(entry.tree.session.sessionId)) continue;
		seen.add(entry.tree.session.sessionId);
		yield entry;
		const { children } = entry.tree;
		for (let index = children.length - 1; index >= 0; index--) {
			stack.push({ tree: children[index]!, parent: entry.tree });
		}
	}
}
