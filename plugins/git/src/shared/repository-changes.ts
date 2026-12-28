import {
	createWorkspaceChangeFilter,
	type FileChangeEvent,
} from "@kilo-desktop/plugin-work-sessions/contracts";

const DEBOUNCE_MS = 75;
/** Upper bound on deferral so a continuously written file cannot starve refreshes. */
const MAX_WAIT_MS = 1_000;
const GIT_METADATA_PATH = /(?:^|[\\/])\.git(?:[\\/]|$)/;
/**
 * Besides dependency trees: VS Code's agent-host git noise
 * (`DEFAULT_AGENT_HOST_WATCH_EXCLUDES`) minus its `**\/.git` — `git init`
 * must still show a folder became a repository — plus linked-worktree reflogs
 * and the scratch files git writes alongside HEAD/index. Unlike VS Code's
 * `DotGitWatcher`, refs below the first level still trigger so a branch
 * created from a terminal reaches the picker.
 */
const EXCLUDES = [
	"**/node_modules/**",
	"**/.git/lfs/**",
	"**/.git/logs/**",
	"**/.git/worktrees/*/logs/**",
	"**/.git/objects/**",
	"**/.git/subtree-cache/**",
	"**/.git/**/*.lock",
	"**/.git/**/FETCH_HEAD",
	"**/.git/**/ORIG_HEAD",
	"**/.git/**/COMMIT_EDITMSG",
	"**/.git/**/fsmonitor--daemon/**",
	"**/*.watchman-cookie-*",
];

export interface FileChangeSource {
	on(event: "changed", listener: (event: FileChangeEvent) => void): () => void;
}

/** What changed since the last batch, normalized with `normalizePath`. */
export interface RepositoryChanges {
	/** Paths in a `.git`: HEAD, refs and the index, which for a worktree live in the main repository's. */
	readonly gitPaths: readonly string[];
	readonly otherPaths: readonly string[];
}

export function normalizePath(value: string): string {
	const slashed = value.replace(/\\/g, "/").replace(/\/+$/, "");
	return /^[a-z]:(?:\/|$)/i.test(slashed) ? slashed.toLowerCase() : slashed;
}

/** Hears file changes that can matter to a repository, debounced with a max wait and without git's noise. */
export function onRepositoryChanges(
	files: FileChangeSource,
	listener: (changes: RepositoryChanges) => void,
): () => void {
	const filter = createWorkspaceChangeFilter({ excludes: EXCLUDES });
	const gitPaths = new Set<string>();
	const otherPaths = new Set<string>();
	let timer: ReturnType<typeof setTimeout> | null = null;
	let firstPendingAt: number | null = null;

	function flush() {
		timer = null;
		firstPendingAt = null;
		const changes = { gitPaths: [...gitPaths], otherPaths: [...otherPaths] };
		gitPaths.clear();
		otherPaths.clear();
		listener(changes);
	}

	const stop = files.on("changed", (event) => {
		const changes = filter(event.changes);
		if (changes.length === 0) return;
		for (const { path } of changes) {
			(GIT_METADATA_PATH.test(path) ? gitPaths : otherPaths).add(normalizePath(path));
		}
		const now = Date.now();
		firstPendingAt ??= now;
		if (timer) clearTimeout(timer);
		const remaining = MAX_WAIT_MS - (now - firstPendingAt);
		timer = setTimeout(flush, Math.max(0, Math.min(DEBOUNCE_MS, remaining)));
	});
	return () => {
		stop();
		if (timer) clearTimeout(timer);
	};
}
