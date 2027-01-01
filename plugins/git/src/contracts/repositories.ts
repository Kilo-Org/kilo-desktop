import { z } from "zod";

import { defineDomainObject, defineEntity, method } from "@kilo-desktop/kernel";
import { workspaceSchema } from "@kilo-desktop/plugin-work-sessions/contracts";

import { diffModeSchema } from "./changes";
import { cloneSourceSchema, gitBranchesResultSchema, gitWorktreeEntrySchema } from "./models";

const path = z.string().min(1).max(32_768);
const branchName = z.string().min(1).max(255);
const directoryInput = z.object({ directory: path });
const nothing = z.undefined();
const count = z.number().int().nonnegative();

export const RepositoryEntity = defineEntity({
	id: "kilo.git/repository",
	description: "The git repository in a folder, keyed by the folder; a worktree has its own.",
});

export const stagedChangesSchema = z.object({
	statusSummary: z.string(),
	diffPatch: z.string(),
	recentCommitSubjects: z.array(z.string()),
});
export type StagedChanges = z.output<typeof stagedChangesSchema>;

export const worktreeBranchRenamedSchema = z.object({
	/** The worktree whose branch was renamed. */
	directory: z.string(),
	branch: z.string(),
});
export type WorktreeBranchRenamed = z.output<typeof worktreeBranchRenamedSchema>;

export const workingTreeSchema = z.object({
	upstream: z.string().nullable(),
	/** Commits the branch has that its upstream lacks, and the other way round. */
	ahead: count,
	behind: count,
	filesChanged: count,
	/** Lines changed since the last commit; null until counted. */
	lines: z.object({ additions: count, deletions: count }).nullable(),
	/** When it was read (ms). */
	observedAt: z.number(),
});
export type WorkingTree = z.output<typeof workingTreeSchema>;

export const repositoryEntrySchema = z.object({
	/**
	 * `missing`: the folder is gone or not in a repository. `unsafe`: git
	 * refuses it over who owns it. `unavailable`: it could not be read. The
	 * fields below are null for all but `regular`.
	 */
	kind: z.enum(["regular", "bare", "missing", "unsafe", "unavailable"]),
	/** The repository's main checkout, shared by its worktrees. */
	mainDirectory: z.string().nullable(),
	/** The top folder of this checkout, which the followed folder may be inside. */
	rootDirectory: z.string().nullable(),
	/** Where git keeps this checkout's HEAD and index; a worktree's is in the main repository's `.git`. */
	gitDirectory: z.string().nullable(),
	/** The branch checked out; null on a detached HEAD. */
	branch: z.string().nullable(),
	/** Without its remote (`main`, not `origin/main`). */
	defaultBranch: z.string().nullable(),
	originUrl: z.string().nullable(),
	/** When `branch` was read (ms). */
	observedAt: z.number(),
	/** Kept current only while a visible window shows the folder; null before one has. */
	workingTree: workingTreeSchema.nullable(),
});
export type RepositoryEntry = z.output<typeof repositoryEntrySchema>;

/**
 * The git repositories in the folders people work in: every workspace folder
 * and every work session's folder that isn't archived. The branch of each is
 * kept current, so a switch in a work session no one is looking at is seen
 * too; uncommitted changes and ahead / behind only for the folders visible
 * windows show. Nothing is read before the first window is visible. Keyed by
 * the folder; a worktree has an entry of its own.
 *
 * The methods run git in any folder inside a workspace folder (VALIDATION
 * otherwise), followed or not; only `clone` works outside them, since it
 * makes the workspace. Absent where git can't run (the browser).
 */
export const Repositories = defineDomainObject({
	id: "kilo.git/repositories",
	home: "main",
	description: "The git repositories in open folders: the state each one is in, and git's actions.",
	state: z.object({ byDirectory: z.record(z.string(), repositoryEntrySchema) }),
	lookup: (state, directory) => state.byDirectory[directory],
	entity: RepositoryEntity,
	methods: {
		/** The folders a window shows (its open work session's), and whether it is visible. */
		setShown: method(
			z.object({
				windowId: z.string().min(1),
				directories: z.array(path).max(64),
				visible: z.boolean(),
			}),
			nothing,
		),
		/** Reads the folder again now, following it from now on when nothing else has it open. */
		refresh: method(directoryInput, nothing),
		/** Null when `directory` is not in a repository. */
		branches: method(directoryInput, gitBranchesResultSchema.nullable()),
		/** Worktrees inside workspace folders, the main checkout first; null outside a repository. */
		worktrees: method(directoryInput, z.array(gitWorktreeEntrySchema).nullable()),
		/** Both sides of a changed file, for expanding diff hunks; null where a side is absent. */
		getDiffContents: method(
			z.object({
				directory: path,
				path,
				oldPath: path.optional(),
				mode: diffModeSchema.optional(),
			}),
			z.object({ oldContents: z.string().nullable(), newContents: z.string().nullable() }),
		),
		/**
		 * Clones `source` into a new folder `<parentPath>/<name>` (which must not
		 * exist yet) and creates a workspace of it, named `name`, through
		 * kilo.work-sessions. The clone is removed again when the workspace
		 * can't be created. BUSINESS while workspaces are absent.
		 */
		clone: method(
			z.object({
				source: cloneSourceSchema,
				name: z.string().trim().min(1).max(255),
				color: z.string().optional(),
				parentPath: path,
			}),
			workspaceSchema,
		),
		/** Makes `directory` an unborn repository on the configured default branch; idempotent. */
		init: method(directoryInput, nothing),
		/**
		 * Switches branch; `kind: "remote"` checks out a local tracking branch.
		 * `create` makes the branch first, from `startPoint` (default HEAD).
		 */
		checkout: method(
			z.object({
				directory: path,
				branch: branchName,
				create: z.boolean().optional(),
				startPoint: branchName.optional(),
				kind: z.enum(["local", "remote"]).optional(),
			}),
			nothing,
		),
		/** Fetches from the remote, unless that was just done. */
		fetch: method(directoryInput, nothing),
		/** Stages everything and describes it, for writing a commit message. */
		stageChanges: method(directoryInput, stagedChangesSchema),
		commit: method(
			z.object({ directory: path, message: z.string().trim().min(1).max(10_000) }),
			nothing,
		),
		/** Pushes the branch checked out now. */
		push: method(directoryInput, nothing),
		pull: method(directoryInput, nothing),
	},
	events: {
		/** Another branch is checked out than when the folder was last read; null is a detached HEAD. */
		"branch-changed": z.object({
			directory: z.string(),
			branch: z.string().nullable(),
			previous: z.string().nullable(),
		}),
		/** A managed worktree's branch got a new name. */
		"worktree-branch-renamed": worktreeBranchRenamedSchema,
		/** A managed worktree whose folder was gone is back. */
		"worktree-restored": z.object({ directory: z.string() }),
	},
});
