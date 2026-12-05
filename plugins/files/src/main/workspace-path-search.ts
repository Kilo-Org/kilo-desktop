import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

import { KernelError } from "@kilo-desktop/kernel";

import { FILE_SEARCH_DEFAULT_LIMIT } from "../contracts/models";
import { GIT_PROBE_CONFIG_ARGS, gitProbeEnv, hasGitRoot, resolveGitBinary } from "./git-binary";

const execFileAsync = promisify(execFile);

const DEFAULT_CACHE_TTL_MS = 10_000;
const MAX_CACHED_ROOTS = 16;
const GIT_LS_FILES_TIMEOUT_MS = 10_000;
const GIT_LS_FILES_MAX_BUFFER = 64 * 1024 * 1024;
const WALK_CONCURRENCY = 16;
const WALK_MAX_ENTRIES = 250_000;
const WALK_TIMEOUT_MS = 10_000;
const MAX_GITIGNORE_BYTES = 128 * 1024;
const MAX_GITIGNORE_RULES = 2_000;
const MAX_GITIGNORE_PATTERN_LENGTH = 512;

const SCORE_BUCKETS = 4;
const PATH_COLLATOR = new Intl.Collator(undefined);

/**
 * Heavy dependency/build directories pruned during fallback filesystem walks
 * when the workspace root has no `.gitignore` file.
 */
const DEFAULT_FALLBACK_IGNORED_DIRS = new Set([
	"node_modules",
	".venv",
	"venv",
	"__pycache__",
	".next",
	".nuxt",
	"target",
]);

interface IndexedPath {
	readonly path: string;
	readonly trimmedLower: string;
	readonly basenameLower: string;
	readonly depth: number;
}

interface CacheEntry {
	readonly entries: readonly IndexedPath[];
	readonly expiresAt: number;
	readonly expiryTimer: ReturnType<typeof setTimeout>;
}

interface InFlightBuild {
	readonly promise: Promise<readonly IndexedPath[]>;
	readonly abort: AbortController;
	readonly generation: number;
}

type GlobToken =
	| { readonly kind: "globstar-dir" }
	| { readonly kind: "globstar" }
	| { readonly kind: "star" }
	| { readonly kind: "qmark" }
	| { readonly kind: "literal"; readonly code: number }
	| { readonly kind: "charclass"; readonly matches: (code: number) => boolean };

interface IgnoreRule {
	readonly basePrefix: string;
	readonly negated: boolean;
	readonly directoryOnly: boolean;
	readonly anchored: boolean;
	readonly tokens: readonly GlobToken[];
}

export interface PathSearchOptions {
	readonly limit?: number;
	readonly refresh?: boolean;
}

export interface PathSearchResult {
	readonly paths: string[];
	readonly truncated: boolean;
}

export interface WorkspacePathSearchOptions {
	/**
	 * Fast-path enumerator for git worktree roots. Return `null` when the folder
	 * is not a git repo or git is unavailable, to fall back to a pruning walk.
	 */
	readonly listGitFiles?: (
		canonicalRoot: string,
		signal?: AbortSignal,
	) => Promise<readonly string[] | null>;
	readonly fileSystem?: typeof fs;
	readonly cacheTtlMs?: number;
	/** Maximum entries collected during a fallback filesystem walk before stopping gracefully. */
	readonly walkMaxEntries?: number;
	/** Maximum wall-clock duration for a fallback filesystem walk before stopping gracefully. */
	readonly walkTimeoutMs?: number;
}

function isAbortError(error: unknown): boolean {
	return (
		error instanceof Error &&
		(error.name === "AbortError" || (error as NodeJS.ErrnoException).code === "ABORT_ERR")
	);
}

function isGitResourceLimitError(error: unknown): boolean {
	if (!error || typeof error !== "object") return false;
	const err = error as NodeJS.ErrnoException & {
		readonly killed?: boolean;
		readonly signal?: string;
	};
	return (
		err.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" ||
		err.code === "ETIMEDOUT" ||
		Boolean(err.killed && err.signal)
	);
}

async function execGitLsFiles(
	git: string,
	canonicalRoot: string,
	args: readonly string[],
	signal?: AbortSignal,
): Promise<string[]> {
	const { stdout } = await execFileAsync(git, [...GIT_PROBE_CONFIG_ARGS, "ls-files", ...args], {
		cwd: canonicalRoot,
		env: gitProbeEnv(),
		maxBuffer: GIT_LS_FILES_MAX_BUFFER,
		timeout: GIT_LS_FILES_TIMEOUT_MS,
		windowsHide: true,
		...(signal ? { signal } : {}),
	});
	return stdout.split("\0").filter((entry) => entry.length > 0);
}

async function defaultListGitFiles(
	canonicalRoot: string,
	signal?: AbortSignal,
): Promise<readonly string[] | null> {
	if (!(await hasGitRoot(canonicalRoot))) return null;
	const git = await resolveGitBinary();
	if (!git) return null;
	try {
		const [listed, deleted] = await Promise.all([
			execGitLsFiles(
				git,
				canonicalRoot,
				["--cached", "--others", "--exclude-standard", "-z"],
				signal,
			),
			execGitLsFiles(git, canonicalRoot, ["--deleted", "-z"], signal),
		]);
		if (deleted.length === 0) return listed;
		const deletedSet = new Set(deleted);
		return listed.filter((entry) => !deletedSet.has(entry));
	} catch (error) {
		if (signal?.aborted || isAbortError(error)) throw error;
		if (isGitResourceLimitError(error)) {
			throw new KernelError(
				"UNAVAILABLE",
				"Workspace search timed out or exceeded the git file list limit.",
			);
		}
		return null;
	}
}

function isExcludedPath(posixPath: string): boolean {
	if (posixPath === ".git" || posixPath.startsWith(".git/")) return true;
	if (posixPath.includes("/.git/") || posixPath.endsWith("/.git")) return true;
	if (posixPath === ".kilo/worktrees" || posixPath.startsWith(".kilo/worktrees/")) return true;
	return false;
}

function parseCharClass(
	pattern: string,
	startIndex: number,
): { readonly token: GlobToken; readonly nextIndex: number } | null {
	let i = startIndex + 1;
	if (i >= pattern.length) return null;
	let negated = false;
	if (pattern[i] === "!" || pattern[i] === "^") {
		negated = true;
		i += 1;
	}
	const singles = new Set<number>();
	const ranges: [number, number][] = [];
	let closed = false;
	let first = true;
	while (i < pattern.length) {
		const ch = pattern[i]!;
		if (ch === "]" && !first) {
			closed = true;
			break;
		}
		first = false;
		let startCode: number;
		if (ch === "\\" && i + 1 < pattern.length) {
			startCode = pattern.charCodeAt(i + 1);
			i += 2;
		} else {
			startCode = pattern.charCodeAt(i);
			i += 1;
		}
		if (i + 1 < pattern.length && pattern[i] === "-" && pattern[i + 1] !== "]") {
			i += 1;
			let endCode: number;
			if (pattern[i] === "\\" && i + 1 < pattern.length) {
				endCode = pattern.charCodeAt(i + 1);
				i += 2;
			} else {
				endCode = pattern.charCodeAt(i);
				i += 1;
			}
			ranges.push(startCode <= endCode ? [startCode, endCode] : [endCode, startCode]);
		} else {
			singles.add(startCode);
		}
	}
	if (!closed) return null;
	const matches = (code: number): boolean => {
		let hit = singles.has(code);
		if (!hit) {
			for (const [lo, hi] of ranges) {
				if (code >= lo && code <= hi) {
					hit = true;
					break;
				}
			}
		}
		return negated ? !hit : hit;
	};
	return { token: { kind: "charclass", matches }, nextIndex: i };
}

/**
 * Compiles a gitignore glob pattern into collapsed non-backtracking tokens.
 * Adjacent wildcards are collapsed so adversarial inputs cannot amplify work.
 */
function compileGlob(pattern: string): GlobToken[] {
	const tokens: GlobToken[] = [];
	const push = (token: GlobToken) => {
		const prev = tokens.at(-1);
		if (prev && prev.kind === token.kind) {
			if (token.kind === "globstar" || token.kind === "globstar-dir" || token.kind === "star") {
				return;
			}
		}
		if (prev?.kind === "globstar" && token.kind === "star") return;
		if (prev?.kind === "star" && token.kind === "globstar") {
			tokens[tokens.length - 1] = token;
			return;
		}
		tokens.push(token);
	};

	for (let i = 0; i < pattern.length; i += 1) {
		const ch = pattern[i]!;
		if (ch === "*") {
			if (pattern[i + 1] === "*") {
				while (pattern[i + 1] === "*") i += 1;
				if (pattern[i + 1] === "/") {
					push({ kind: "globstar-dir" });
					i += 1;
				} else {
					push({ kind: "globstar" });
				}
			} else {
				push({ kind: "star" });
			}
		} else if (ch === "?") {
			push({ kind: "qmark" });
		} else if (ch === "[") {
			const parsed = parseCharClass(pattern, i);
			if (parsed) {
				push(parsed.token);
				i = parsed.nextIndex;
			} else {
				push({ kind: "literal", code: ch.charCodeAt(0) });
			}
		} else if (ch === "\\") {
			const next = pattern[i + 1];
			if (next !== undefined) {
				push({ kind: "literal", code: next.charCodeAt(0) });
				i += 1;
			}
		} else {
			push({ kind: "literal", code: ch.charCodeAt(0) });
		}
	}
	return tokens;
}

/**
 * Linear-time-per-token dynamic programming glob matcher (`O(tokens * text)`),
 * immune to catastrophic backtracking (ReDoS).
 */
function matchGlobTokens(tokens: readonly GlobToken[], text: string): boolean {
	const textLength = text.length;
	let dp = new Uint8Array(textLength + 1);
	let next = new Uint8Array(textLength + 1);
	dp[0] = 1;

	for (const token of tokens) {
		next.fill(0);
		let anyReachable = false;

		switch (token.kind) {
			case "globstar": {
				let active = 0;
				for (let j = 0; j <= textLength; j += 1) {
					if (dp[j]) active = 1;
					if (active) {
						next[j] = 1;
						anyReachable = true;
					}
				}
				break;
			}
			case "globstar-dir": {
				let active = 0;
				for (let j = 0; j <= textLength; j += 1) {
					if (dp[j]) {
						next[j] = 1;
						active = 1;
						anyReachable = true;
					} else if (active && j > 0 && text.charCodeAt(j - 1) === 47) {
						next[j] = 1;
						anyReachable = true;
					}
				}
				break;
			}
			case "star": {
				let active = 0;
				for (let j = 0; j <= textLength; j += 1) {
					if (j > 0 && text.charCodeAt(j - 1) === 47) active = 0;
					if (dp[j]) active = 1;
					if (active) {
						next[j] = 1;
						anyReachable = true;
					}
				}
				break;
			}
			case "qmark": {
				for (let j = 0; j < textLength; j += 1) {
					if (dp[j] && text.charCodeAt(j) !== 47) {
						next[j + 1] = 1;
						anyReachable = true;
					}
				}
				break;
			}
			case "charclass": {
				for (let j = 0; j < textLength; j += 1) {
					if (dp[j]) {
						const code = text.charCodeAt(j);
						if (code !== 47 && token.matches(code)) {
							next[j + 1] = 1;
							anyReachable = true;
						}
					}
				}
				break;
			}
			case "literal": {
				for (let j = 0; j < textLength; j += 1) {
					if (dp[j] && text.charCodeAt(j) === token.code) {
						next[j + 1] = 1;
						anyReachable = true;
					}
				}
				break;
			}
		}

		if (!anyReachable) return false;
		const swap = dp;
		dp = next;
		next = swap;
	}

	return dp[textLength] === 1;
}

function parseGitignore(content: string, dirRelative: string): IgnoreRule[] {
	const bounded =
		content.length > MAX_GITIGNORE_BYTES ? content.slice(0, MAX_GITIGNORE_BYTES) : content;
	const basePrefix = dirRelative ? `${dirRelative}/` : "";
	const rules: IgnoreRule[] = [];
	for (const rawLine of bounded.split(/\r?\n/u)) {
		if (rules.length >= MAX_GITIGNORE_RULES) break;
		// Strip trailing unescaped spaces.
		let line = rawLine.replace(/(?<!\\)[ \t]+$/u, "");
		if (!line || line.startsWith("#")) continue;

		let negated = false;
		if (line.startsWith("!")) {
			negated = true;
			line = line.slice(1);
		} else if (line.startsWith("\\#") || line.startsWith("\\!")) {
			line = line.slice(1);
		}
		if (!line) continue;

		let directoryOnly = false;
		if (line.endsWith("/")) {
			directoryOnly = true;
			line = line.replace(/\/+$/u, "");
		}
		if (!line) continue;

		const hadLeadingSlash = line.startsWith("/");
		if (hadLeadingSlash) line = line.slice(1);
		if (!line || line.length > MAX_GITIGNORE_PATTERN_LENGTH) continue;

		const anchored = hadLeadingSlash || line.includes("/");
		rules.push({
			basePrefix,
			negated,
			directoryOnly,
			anchored,
			tokens: compileGlob(line),
		});
	}
	return rules;
}

function isIgnoredByRules(
	rules: readonly IgnoreRule[],
	relPath: string,
	isDirectory: boolean,
): boolean {
	let ignored = false;
	for (const rule of rules) {
		if (rule.directoryOnly && !isDirectory) continue;
		if (rule.basePrefix && !relPath.startsWith(rule.basePrefix)) continue;
		const localPath = rule.basePrefix ? relPath.slice(rule.basePrefix.length) : relPath;
		const slash = localPath.lastIndexOf("/");
		const target = rule.anchored
			? localPath
			: slash === -1
				? localPath
				: localPath.slice(slash + 1);
		if (matchGlobTokens(rule.tokens, target)) {
			ignored = !rule.negated;
		}
	}
	return ignored;
}

function toIndexedPath(posixPath: string): IndexedPath {
	const trimmed = posixPath.endsWith("/") ? posixPath.slice(0, -1) : posixPath;
	const slash = trimmed.lastIndexOf("/");
	const basename = slash === -1 ? trimmed : trimmed.slice(slash + 1);
	let depth = 0;
	for (let i = 0; i < trimmed.length; i += 1) {
		if (trimmed.charCodeAt(i) === 47) depth += 1;
	}
	return {
		path: posixPath,
		trimmedLower: trimmed.toLowerCase(),
		basenameLower: basename.toLowerCase(),
		depth,
	};
}

function compareIndexedEntries(a: IndexedPath, b: IndexedPath): number {
	return (
		a.depth - b.depth || a.path.length - b.path.length || PATH_COLLATOR.compare(a.path, b.path)
	);
}

function buildEntriesFromFiles(files: readonly string[]): IndexedPath[] {
	const unique = new Set<string>();
	for (const raw of files) {
		const normalized = raw.replaceAll("\\", "/").replace(/^\.\//u, "");
		if (!normalized || isExcludedPath(normalized)) continue;
		unique.add(normalized);
		let slash = normalized.indexOf("/");
		while (slash !== -1) {
			unique.add(normalized.slice(0, slash + 1));
			slash = normalized.indexOf("/", slash + 1);
		}
	}
	const entries: IndexedPath[] = [];
	for (const item of unique) {
		entries.push(toIndexedPath(item));
	}
	entries.sort(compareIndexedEntries);
	return entries;
}

/**
 * Scores an entry with substring tiers (`0..3`) aligned to `@pierre/trees`'s
 * client-side substring filter so every server match renders and highlights.
 */
function scoreEntry(entry: IndexedPath, query: string): number | null {
	if (entry.basenameLower === query) return 0;
	if (entry.basenameLower.startsWith(query)) return 1;
	if (entry.basenameLower.includes(query)) return 2;
	if (entry.trimmedLower.includes(query)) return 3;
	return null;
}

/**
 * Indexes and searches workspace-relative POSIX paths (files and directories)
 * without a global 25,000-entry truncation cap.
 *
 * Ownership & invariants:
 * - Each cache entry is keyed by canonical workspace root, pre-sorted in
 *   tie-break order so queries run in O(N) without per-keystroke sorting,
 *   bounded to `MAX_CACHED_ROOTS` LRU entries, and proactively evicted via an
 *   unref'd timer when its `cacheTtlMs` expires.
 * - Per-root generations and `AbortController`s ensure `invalidate()` and
 *   `{ refresh: true }` cancel superseded builds and prevent stale in-flight
 *   builds from overwriting newer cache state.
 * - In git worktree roots, `git ls-files --cached --others --exclude-standard`
 *   (minus `--deleted` tracked paths) enumerates live files directly via git's
 *   index without walking `node_modules` or build output; non-git folders (or
 *   when git is unavailable / a custom `fileSystem` is injected) fall back to
 *   a bounded pruning `readdir` walker that parses `.gitignore` with a
 *   non-backtracking linear-time glob matcher.
 */
export class WorkspacePathSearch {
	private readonly cache = new Map<string, CacheEntry>();
	private readonly inFlight = new Map<string, InFlightBuild>();
	private readonly generations = new Map<string, number>();
	private readonly listGitFiles:
		| ((canonicalRoot: string, signal?: AbortSignal) => Promise<readonly string[] | null>)
		| null;
	private readonly fileSystem: typeof fs;
	private readonly cacheTtlMs: number;
	private readonly walkMaxEntries: number;
	private readonly walkTimeoutMs: number;

	constructor(options: WorkspacePathSearchOptions = {}) {
		this.fileSystem = options.fileSystem ?? fs;
		// When a custom filesystem is injected in tests without an explicit git
		// override, skip shelling out to real git so tests exercise the walk.
		this.listGitFiles =
			options.listGitFiles !== undefined
				? options.listGitFiles
				: options.fileSystem
					? null
					: defaultListGitFiles;
		this.cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
		this.walkMaxEntries = options.walkMaxEntries ?? WALK_MAX_ENTRIES;
		this.walkTimeoutMs = options.walkTimeoutMs ?? WALK_TIMEOUT_MS;
	}

	invalidate(canonicalRoot: string): void {
		this.nextGeneration(canonicalRoot);
		this.deleteCacheEntry(canonicalRoot);
		const pending = this.inFlight.get(canonicalRoot);
		if (pending) {
			this.inFlight.delete(canonicalRoot);
			pending.abort.abort();
		}
	}

	async search(
		canonicalRoot: string,
		rawQuery: string,
		options: PathSearchOptions = {},
	): Promise<PathSearchResult> {
		const query = rawQuery.trim().replaceAll("\\", "/").toLowerCase();
		if (query.length === 0) return { paths: [], truncated: false };
		const limit = options.limit ?? FILE_SEARCH_DEFAULT_LIMIT;
		const entries = await this.getEntries(canonicalRoot, options.refresh ?? false);

		// Entries are pre-sorted by (depth, length, path), so bucketing by score
		// preserves exact ranking without sorting all matches on every keystroke.
		const buckets: string[][] = Array.from({ length: SCORE_BUCKETS }, () => []);
		let totalMatches = 0;
		for (const entry of entries) {
			const score = scoreEntry(entry, query);
			if (score === null) continue;
			totalMatches += 1;
			if (buckets[score]!.length < limit) {
				buckets[score]!.push(entry.path);
			}
		}

		const paths: string[] = [];
		for (const bucket of buckets) {
			for (const item of bucket) {
				paths.push(item);
				if (paths.length === limit) break;
			}
			if (paths.length === limit) break;
		}

		return {
			paths,
			truncated: totalMatches > limit,
		};
	}

	private nextGeneration(canonicalRoot: string): number {
		const next = (this.generations.get(canonicalRoot) ?? 0) + 1;
		this.generations.set(canonicalRoot, next);
		return next;
	}

	private deleteCacheEntry(canonicalRoot: string): void {
		const existing = this.cache.get(canonicalRoot);
		if (!existing) return;
		clearTimeout(existing.expiryTimer);
		this.cache.delete(canonicalRoot);
	}

	private async getEntries(
		canonicalRoot: string,
		refresh: boolean,
	): Promise<readonly IndexedPath[]> {
		if (refresh) {
			this.deleteCacheEntry(canonicalRoot);
			const previous = this.inFlight.get(canonicalRoot);
			if (previous) {
				this.inFlight.delete(canonicalRoot);
				previous.abort.abort();
			}
		} else {
			const cached = this.cache.get(canonicalRoot);
			if (cached && cached.expiresAt > Date.now()) {
				// Refresh LRU position.
				this.cache.delete(canonicalRoot);
				this.cache.set(canonicalRoot, cached);
				return cached.entries;
			}
			if (cached) {
				this.deleteCacheEntry(canonicalRoot);
			}
			const pending = this.inFlight.get(canonicalRoot);
			if (pending) return pending.promise;
		}

		const generation = this.nextGeneration(canonicalRoot);
		const abort = new AbortController();
		const promise = this.buildIndex(canonicalRoot, abort.signal).then(
			(entries) => {
				if (this.inFlight.get(canonicalRoot)?.generation === generation) {
					this.inFlight.delete(canonicalRoot);
				}
				if (this.generations.get(canonicalRoot) === generation && !abort.signal.aborted) {
					this.storeCache(canonicalRoot, entries);
				}
				return entries;
			},
			(error) => {
				if (this.inFlight.get(canonicalRoot)?.generation === generation) {
					this.inFlight.delete(canonicalRoot);
				}
				// If superseded by a newer refresh/invalidation while waiting, follow it.
				if (abort.signal.aborted) {
					const replacement = this.inFlight.get(canonicalRoot);
					if (replacement) return replacement.promise;
					const freshCached = this.cache.get(canonicalRoot);
					if (freshCached && freshCached.expiresAt > Date.now()) return freshCached.entries;
				}
				throw error;
			},
		);
		this.inFlight.set(canonicalRoot, { promise, abort, generation });
		return promise;
	}

	private storeCache(canonicalRoot: string, entries: readonly IndexedPath[]): void {
		this.deleteCacheEntry(canonicalRoot);
		const expiresAt = Date.now() + this.cacheTtlMs;
		const expiryTimer = setTimeout(() => {
			const current = this.cache.get(canonicalRoot);
			if (current && current.expiresAt <= Date.now()) {
				this.cache.delete(canonicalRoot);
			}
		}, this.cacheTtlMs);
		expiryTimer.unref?.();
		this.cache.set(canonicalRoot, { entries, expiresAt, expiryTimer });
		while (this.cache.size > MAX_CACHED_ROOTS) {
			const oldest = this.cache.keys().next().value;
			if (oldest === undefined) break;
			this.deleteCacheEntry(oldest);
		}
	}

	private async buildIndex(
		canonicalRoot: string,
		signal: AbortSignal,
	): Promise<readonly IndexedPath[]> {
		if (this.listGitFiles) {
			const gitFiles = await this.listGitFiles(canonicalRoot, signal).catch((error) => {
				if (signal.aborted || isAbortError(error) || error instanceof KernelError) {
					throw error;
				}
				return null;
			});
			if (gitFiles !== null) {
				return buildEntriesFromFiles(gitFiles);
			}
		}
		return this.walkFilesystem(canonicalRoot, signal);
	}

	/**
	 * Bounded pruning directory walk for non-git workspaces: reads `.gitignore`
	 * per directory and skips ignored folders before descending into them.
	 */
	private async walkFilesystem(
		canonicalRoot: string,
		signal: AbortSignal,
	): Promise<readonly IndexedPath[]> {
		const entries: IndexedPath[] = [];
		const deadline = Date.now() + this.walkTimeoutMs;
		let rootHasGitignore = false;
		const queue: {
			readonly dirPath: string;
			readonly dirRelative: string;
			readonly rules: readonly IgnoreRule[];
		}[] = [{ dirPath: canonicalRoot, dirRelative: "", rules: [] }];
		let queueHead = 0;

		const visitDirectory = async (task: {
			readonly dirPath: string;
			readonly dirRelative: string;
			readonly rules: readonly IgnoreRule[];
		}) => {
			if (signal.aborted || entries.length >= this.walkMaxEntries || Date.now() >= deadline) {
				return;
			}
			let dirents: fs.Dirent[];
			try {
				dirents = await this.fileSystem.promises.readdir(task.dirPath, { withFileTypes: true });
			} catch {
				return;
			}
			if (signal.aborted) return;

			let activeRules = task.rules;
			const hasLocalGitignore = dirents.some(
				(entry) => entry.name === ".gitignore" && entry.isFile(),
			);
			if (hasLocalGitignore) {
				if (task.dirRelative === "") rootHasGitignore = true;
				try {
					const raw = await this.fileSystem.promises.readFile(
						path.join(task.dirPath, ".gitignore"),
						"utf8",
					);
					const localRules = parseGitignore(raw, task.dirRelative);
					if (localRules.length > 0) {
						activeRules = [...task.rules, ...localRules];
					}
				} catch {
					// Ignore unreadable .gitignore files.
				}
			}

			const prefix = task.dirRelative ? `${task.dirRelative}/` : "";
			for (const entry of dirents) {
				if (entries.length >= this.walkMaxEntries) break;
				if (entry.isSymbolicLink()) continue;
				const relPath = `${prefix}${entry.name}`;
				if (isExcludedPath(relPath)) continue;

				if (entry.isDirectory()) {
					if (!rootHasGitignore && DEFAULT_FALLBACK_IGNORED_DIRS.has(entry.name)) continue;
					if (isIgnoredByRules(activeRules, relPath, true)) continue;
					entries.push(toIndexedPath(`${relPath}/`));
					queue.push({
						dirPath: path.join(task.dirPath, entry.name),
						dirRelative: relPath,
						rules: activeRules,
					});
				} else if (entry.isFile()) {
					if (isIgnoredByRules(activeRules, relPath, false)) continue;
					entries.push(toIndexedPath(relPath));
				}
			}
		};

		while (
			queueHead < queue.length &&
			!signal.aborted &&
			entries.length < this.walkMaxEntries &&
			Date.now() < deadline
		) {
			const batchEnd = Math.min(queueHead + WALK_CONCURRENCY, queue.length);
			const batch = queue.slice(queueHead, batchEnd);
			queueHead = batchEnd;
			await Promise.all(batch.map(visitDirectory));
		}

		entries.sort(compareIndexedEntries);
		return entries;
	}
}
