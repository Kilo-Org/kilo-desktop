import { escapeGlob, toPosixPath } from "@kilo-desktop/plugin-work-sessions/contracts";

import { KILO_WORKTREE_SEGMENTS, type DiffMode, type GitRepositoryType } from "../../../contracts";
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

/**
 * `gitDir` may be realpath'd (`/var` → `/private/var`) while watcher events
 * carry workspace-path form, so a glob is built from it only when no
 * syntactic form exists: a `.git` dir is re-anchored to the syntactic
 * top-level directory, and a linked worktree's admin dir is matched by name.
 */
function gitDirInclude(topLevelWorkingDirectory: string, gitDir: string): string {
	const posixGitDir = toPosixPath(gitDir).replace(TRAILING_SLASHES, "");
	if (folderName(posixGitDir) === ".git") return `${toGlobPrefix(topLevelWorkingDirectory)}/.git/*`;
	const worktreeName = LINKED_WORKTREE_GIT_DIR.exec(posixGitDir)?.[1];
	if (worktreeName !== undefined) return `**/.git/worktrees/${escapeGlob(worktreeName)}/*`;
	return `${escapeGlob(posixGitDir)}/*`;
}

function committedRefIncludes(prefix: string): string[] {
	return [`${prefix}/refs/heads/**`, `${prefix}/refs/remotes/**`, `${prefix}/packed-refs`];
}

function committedGitDirIncludes(topLevelWorkingDirectory: string, gitDir: string): string[] {
	const posixGitDir = toPosixPath(gitDir).replace(TRAILING_SLASHES, "");
	if (folderName(posixGitDir) === ".git") {
		const prefix = `${toGlobPrefix(topLevelWorkingDirectory)}/.git`;
		return [`${prefix}/HEAD`, ...committedRefIncludes(prefix)];
	}
	const worktreeName = LINKED_WORKTREE_GIT_DIR.exec(posixGitDir)?.[1];
	if (worktreeName !== undefined) {
		return [
			`**/.git/worktrees/${escapeGlob(worktreeName)}/HEAD`,
			...committedRefIncludes("**/.git"),
		];
	}
	const escaped = escapeGlob(posixGitDir);
	return [`${escaped}/HEAD`, ...committedRefIncludes(escaped)];
}

/**
 * The live-reload watch scope for a Changes view of `directory`. A resolved
 * `regular` repository widens it to the whole repo (the patch is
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
	repositoryType: GitRepositoryType | undefined,
	mode: DiffMode = "uncommitted",
): DiffWatchScope {
	if (mode === "committed") {
		if (repositoryType?.kind !== "regular") {
			const fallbackPrefix = `${toGlobPrefix(directory)}/.git`;
			return {
				workingTreeDirs: [],
				workingTreeExcludes: [],
				gitDirIncludes: [
					`${fallbackPrefix}/HEAD`,
					...committedRefIncludes(fallbackPrefix),
					`**/.git/worktrees/${escapeGlob(folderName(directory))}/HEAD`,
					...committedRefIncludes("**/.git"),
				],
			};
		}
		const { topLevelWorkingDirectory, gitDir } = repositoryType;
		return {
			workingTreeDirs: [],
			workingTreeExcludes: [],
			gitDirIncludes: committedGitDirIncludes(topLevelWorkingDirectory, gitDir),
		};
	}

	if (repositoryType?.kind !== "regular") {
		return {
			workingTreeDirs: [directory],
			workingTreeExcludes: workingTreeExcludes(directory),
			gitDirIncludes: [
				`${toGlobPrefix(directory)}/.git/*`,
				`**/.git/worktrees/${escapeGlob(folderName(directory))}/*`,
			],
		};
	}
	const { topLevelWorkingDirectory, gitDir } = repositoryType;
	return {
		workingTreeDirs: [topLevelWorkingDirectory],
		workingTreeExcludes: workingTreeExcludes(topLevelWorkingDirectory),
		gitDirIncludes: [gitDirInclude(topLevelWorkingDirectory, gitDir)],
	};
}
