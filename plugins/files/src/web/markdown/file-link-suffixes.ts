function basename(path: string): string {
	return path.replaceAll("\\", "/").split("/").at(-1) ?? path;
}

function parentSegments(path: string): string[] {
	return path.replaceAll("\\", "/").split("/").filter(Boolean).slice(0, -1);
}

/**
 * For paths that share a file name, the shortest parent folders (at least two
 * when there are) that tell each apart: `a/src/index.ts` and `b/src/index.ts`
 * get `a/src` and `b/src`. Paths with a unique file name get none.
 */
export function parentSuffixesByPath(paths: Iterable<string>): Map<string, string> {
	const groups = new Map<string, Set<string>>();
	for (const path of paths) {
		const group = groups.get(basename(path)) ?? new Set<string>();
		group.add(path);
		groups.set(basename(path), group);
	}

	const suffixes = new Map<string, string>();
	for (const group of groups.values()) {
		const uniquePaths = [...group];
		if (uniquePaths.length < 2) continue;
		for (const path of uniquePaths) {
			const segments = parentSegments(path);
			if (segments.length === 0) continue;
			let uniqueDepth = segments.length;
			for (let depth = 1; depth <= segments.length; depth += 1) {
				const candidate = segments.slice(-depth).join("/");
				const collision = uniquePaths.some(
					(otherPath) =>
						otherPath !== path && parentSegments(otherPath).slice(-depth).join("/") === candidate,
				);
				if (!collision) {
					uniqueDepth = depth;
					break;
				}
			}
			const suffixDepth = Math.min(segments.length, Math.max(uniqueDepth, 2));
			suffixes.set(path, segments.slice(-suffixDepth).join("/"));
		}
	}
	return suffixes;
}

/**
 * The file chips one rendered markdown shows, so chips for files with the
 * same name add the parent folders that tell them apart. Chips mount as
 * Words islands, independently of each other, so each registers its path
 * while shown and reads its suffix from here.
 */
export class FileLinkSuffixes {
	private readonly counts = new Map<string, number>();
	private readonly listeners = new Set<() => void>();
	private suffixes: ReadonlyMap<string, string> = new Map();

	register(path: string): () => void {
		this.counts.set(path, (this.counts.get(path) ?? 0) + 1);
		this.recompute();
		return () => {
			const count = (this.counts.get(path) ?? 1) - 1;
			if (count > 0) this.counts.set(path, count);
			else this.counts.delete(path);
			this.recompute();
		};
	}

	suffixFor(path: string): string | undefined {
		return this.suffixes.get(path);
	}

	readonly subscribe = (listener: () => void): (() => void) => {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	};

	private recompute() {
		this.suffixes = parentSuffixesByPath(this.counts.keys());
		for (const listener of this.listeners) listener();
	}
}
