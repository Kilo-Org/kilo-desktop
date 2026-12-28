import { z } from "zod";

import { defineDomainObject, method } from "@kilo-desktop/kernel";

const path = z.string().min(1).max(32_768);
const nothing = z.undefined();
const count = z.number().int().nonnegative();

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
 */
export const Repositories = defineDomainObject({
	id: "kilo.git/repositories",
	home: "main",
	description: "The git repositories in open folders, and the state each one is in.",
	state: z.object({ byDirectory: z.record(z.string(), repositoryEntrySchema) }),
	lookup: (state, directory) => state.byDirectory[directory],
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
		refresh: method(z.object({ directory: path }), nothing),
	},
	events: {
		/** Another branch is checked out than when the folder was last read; null is a detached HEAD. */
		"branch-changed": z.object({
			directory: z.string(),
			branch: z.string().nullable(),
			previous: z.string().nullable(),
		}),
	},
});
