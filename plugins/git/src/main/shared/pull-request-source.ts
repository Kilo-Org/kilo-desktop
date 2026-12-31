import type { WorkSession, Workspace } from "@kilo-desktop/plugin-work-sessions/contracts";

import type {
	GithubCliStatus,
	PullRequest,
	PullRequestContext,
	PullRequestSnapshot,
} from "../../contracts";

/** A branch of the repository checked out in `directory`, whether or not it is checked out itself. */
export interface DirectoryBranch {
	readonly directory: string;
	readonly branch: string;
}

export interface CreatePullRequestInput {
	readonly directory: string;
	readonly baseBranch: string;
	readonly headBranch: string;
	readonly title: string;
	readonly body: string;
}

/** Looks up and creates pull requests: the repository area's git service, or a test's stand-in. */
export interface PullRequestSource {
	snapshot(directory: string): Promise<PullRequestSnapshot>;
	/** At most `MAX_BATCHED_DIRECTORIES`; a null snapshot was not answered. */
	snapshots(
		directories: readonly string[],
	): Promise<readonly { directory: string; snapshot: PullRequestSnapshot | null }[]>;
	branchSnapshot(branch: DirectoryBranch): Promise<PullRequestSnapshot>;
	/** Answered in order; a null snapshot was not answered. */
	branchSnapshots(
		branches: readonly DirectoryBranch[],
	): Promise<readonly (PullRequestSnapshot | null)[]>;
	/** The branch work in `directory` belongs to; null on the default branch or a detached HEAD. */
	workBranch(directory: string): Promise<string | null>;
	/** Whether the GitHub CLI can be used; a recent answer is reused unless `force`. */
	githubStatus(force: boolean): Promise<GithubCliStatus>;
	/** What a pull request of `directory`'s branch against `baseBranch` would contain. */
	context(directory: string, baseBranch: string): Promise<PullRequestContext>;
	/** Creates a draft. */
	create(input: CreatePullRequestInput): Promise<PullRequest>;
}

/** Pre-indexed map of workspace id → primary folder path for batch session-directory lookups. */
export function primaryFolderByWorkspace(
	workspaces: readonly Workspace[],
): Map<string, string | undefined> {
	return new Map(
		workspaces.map((workspace) => [
			workspace.id,
			workspace.folders.find((folder) => folder.isPrimary)?.path,
		]),
	);
}

/**
 * Directory whose checkout holds `workSession`'s pull request: its own copy,
 * else its workspace's primary folder. Workspace-less sessions return `null`
 * so `PullRequests` polling and `pull-request-pending` always agree.
 */
export function workSessionPullRequestDirectory(
	workSession: Pick<WorkSession, "workspaceId" | "directory">,
	workspaces: readonly Workspace[],
	primaryFolders?: ReadonlyMap<string, string | undefined>,
): string | null {
	if (!workSession.workspaceId) return null;
	if (workSession.directory) return workSession.directory;
	if (primaryFolders) {
		return primaryFolders.get(workSession.workspaceId) ?? null;
	}
	const workspace = workspaces.find((candidate) => candidate.id === workSession.workspaceId);
	return workspace?.folders.find((folder) => folder.isPrimary)?.path ?? null;
}
