import { escapeGlob, toPosixPath } from "@kilo-desktop/plugin-work-sessions/contracts";

import { KILO_WORKTREE_SEGMENTS, type DiffMode, type RepositoryEntry } from "../../../contracts";
import { folderName } from "./folder-name";

export interface DiffWatchScope {
	/** Native directories for `useFileChanges`' `dirs` (escaped there). */
	readonly workingTreeDirs: string[];
	/** Final globs suppressed on the working-tree subscription. */
	readonly workingTreeExcludes: string[];
	/** Final globs for the git-dir subscription. */
	readonly gitDirIncludes: string[];
}

const LINKED_WORKTREE_GIT_DIR = /\/\.git\/worktrees\/([^/]+)$/u;
const ANY_LINKED_WORKTREE_GIT_DIR = /^(.+)\/worktrees\/[^/]+$/u;
const TRAILING_SLASHES = /\/+$/u;

function toGlobPrefix(path: string): string {
	return escapeGlob(toPosixPath(path).replace(TRAILING_SLASHES, ""));
}

function workingTreeExcludes(root: string): string[] {
	return [
		"**/.git/**",
		"**/.watchman-cookie-*",
		`${toGlobPrefix(root)}/${KILO_WORKTREE_SEGMENTS.join("/")}/**`,
	];
}

interface GitDirPrefixes {
	readonly headDirPrefix: string;
	readonly commonDirPrefix: string;
}

/**
 * `gitDir` may be realpath'd (`/var` → `/private/var`) while watcher events
 * carry workspace-path form, so a glob is built from it only when no
 * syntactic form exists: a `.git` dir is re-anchored to the syntactic
 * top-level directory, and a linked worktree's admin dir is matched by name.
 */
function resolveGitDirPrefixes(topLevelWorkingDirectory: string, gitDir: string): GitDirPrefixes {
	const posixGitDir = toPosixPath(gitDir).replace(TRAILING_SLASHES, "");
	if (folderName(posixGitDir) === ".git") {
		const prefix = `${toGlobPrefix(topLevelWorkingDirectory)}/.git`;
		return { headDirPrefix: prefix, commonDirPrefix: prefix };
	}
	const worktreeName = LINKED_WORKTREE_GIT_DIR.exec(posixGitDir)?.[1];
	if (worktreeName !== undefined) {
		return {
			headDirPrefix: `**/.git/worktrees/${escapeGlob(worktreeName)}`,
			commonDirPrefix: "**/.git",
		};
	}
	const nonDotGitCommonDir = ANY_LINKED_WORKTREE_GIT_DIR.exec(posixGitDir)?.[1];
	if (nonDotGitCommonDir !== undefined) {
		return {
			headDirPrefix: escapeGlob(posixGitDir),
			commonDirPrefix: escapeGlob(nonDotGitCommonDir),
		};
	}
	const escaped = escapeGlob(posixGitDir);
	return { headDirPrefix: escaped, commonDirPrefix: escaped };
}

function gitDirIncludesForPrefixes(
	prefixes: ReadonlyArray<GitDirPrefixes>,
	mode: DiffMode,
): string[] {
	if (mode === "committed") {
		return prefixes.flatMap(({ headDirPrefix, commonDirPrefix }) => [
			`${headDirPrefix}/HEAD`,
			`${commonDirPrefix}/refs/heads/**`,
			`${commonDirPrefix}/refs/remotes/**`,
			`${commonDirPrefix}/packed-refs`,
			`${commonDirPrefix}/reftable/**`,
		]);
	}
	return prefixes.map(({ headDirPrefix }) => `${headDirPrefix}/*`);
}

/**
 * The live-reload watch scope for a Changes view of `directory`. A repository
 * that was read widens it to the whole repo (the patch is
 * tree-wide); otherwise it falls back to assuming `directory` is the repo
 * root, guessing a linked worktree's admin dir from the folder name, which
 * also covers a `git init` run after the view opened.
 *
 * In `committed` mode, working-tree edits cannot alter `merge-base..HEAD`,
 * so `workingTreeDirs` is empty and `.git` watching narrows to `HEAD` plus
 * the common `.git` dir's `refs/heads/**`, `refs/remotes/**`, and `packed-refs`.
 */
export function resolveDiffWatchScope(
	directory: string,
	repository: Pick<RepositoryEntry, "rootDirectory" | "gitDirectory"> | undefined,
	mode: DiffMode = "uncommitted",
): DiffWatchScope {
	const { rootDirectory = null, gitDirectory = null } = repository ?? {};
	const root = rootDirectory ?? directory;
	const prefixes: GitDirPrefixes[] =
		rootDirectory !== null && gitDirectory !== null
			? [resolveGitDirPrefixes(rootDirectory, gitDirectory)]
			: [
					{
						headDirPrefix: `${toGlobPrefix(directory)}/.git`,
						commonDirPrefix: `${toGlobPrefix(directory)}/.git`,
					},
					{
						headDirPrefix: `**/.git/worktrees/${escapeGlob(folderName(directory))}`,
						commonDirPrefix: "**/.git",
					},
				];
	return {
		workingTreeDirs: mode === "committed" ? [] : [root],
		workingTreeExcludes: mode === "committed" ? [] : workingTreeExcludes(root),
		gitDirIncludes: gitDirIncludesForPrefixes(prefixes, mode),
	};
}
