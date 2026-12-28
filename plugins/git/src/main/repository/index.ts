import {
	environmentReady,
	KernelApp,
	mainHost,
	type DomainObjectProvider,
	type PluginSdk,
} from "@kilo-desktop/kernel";
import { Notifications } from "@kilo-desktop/plugin-shell/contracts";
import {
	Vcs,
	Workspaces,
	type VcsImplementation,
} from "@kilo-desktop/plugin-work-sessions/contracts";

import { GIT_PROTOCOL_SCHEME, Repository } from "../../contracts";
import type { RepositorySource } from "../repositories";
import type { PullRequestSource } from "../shared/pull-request-source";
import { createGitProtocolHandler } from "./git-protocol";
import type { GitClientSlice } from "../shared/git-client";
import { GitService, type WorkspaceAccess } from "./git-service";
import { isManagedBranch } from "./worktree-manager";

export interface RepositoryOptions {
	/** Replaces the git client (tests). */
	readonly createClient?: () => GitClientSlice;
	/** Hears that an action here changed the repository in `directory`, or tried to. */
	readonly onActed?: (directory: string) => void;
}

export interface RepositoryArea {
	/** kilo.git's `kilo.work-sessions/vcs` implementation, as contributed. */
	readonly vcs: VcsImplementation;
	/** Pull request lookups and creation through the same git service. */
	readonly pullRequestSource: PullRequestSource;
	/** Reads of a repository's state through the same git service. */
	readonly repositorySource: RepositorySource;
}

export const productionRepositoryOptions: RepositoryOptions = {};

/** kilo.work-sessions' authoriser and folders, looked up per call; absent workspaces answer null. */
function workspaceAccess(sdk: PluginSdk): WorkspaceAccess {
	return {
		authorize: async (directory) => {
			const workspaces = sdk.domainObjects.get(Workspaces);
			if (!workspaces) return null;
			const { allowed } = await workspaces.methods.authorize({ path: directory, rule: "inside" });
			return allowed;
		},
		folderPaths: async () => {
			const workspaces = sdk.domainObjects.get(Workspaces);
			if (!workspaces) return null;
			return workspaces
				.getState()
				.workspaces.flatMap((workspace) => workspace.folders.map((folder) => folder.path));
		},
	};
}

/** Runs an action, then says its repository changed; a failed one may have got part way. */
type Acting = <Result>(directory: string, action: Promise<Result>) => Promise<Result>;

function provideRepository(
	sdk: PluginSdk,
	service: GitService,
	acting: Acting,
	fetching: (directory: string) => Promise<void>,
): DomainObjectProvider<typeof Repository> {
	return sdk.domainObjects.provide(Repository, () => ({
		initialState: {},
		methods: {
			available: () => service.available(),
			status: ({ directory }) => service.status(directory),
			branches: ({ directory }) => service.branches(directory),
			repositoryType: ({ directory }) => service.repositoryType(directory),
			defaultBranch: ({ directory }) => service.defaultBranch(directory),
			worktrees: ({ directory }) => service.worktrees(directory),
			checkout: ({ directory, branch, create, startPoint, kind }) =>
				acting(directory, service.checkout(directory, branch, create, startPoint, kind)),
			init: ({ directory }) => acting(directory, service.init(directory)),
			getDiffContents: ({ directory, path, oldPath, mode }) =>
				service.getDiffContents({
					workingDirectory: directory,
					path,
					...(oldPath === undefined ? {} : { oldPath }),
					...(mode === undefined ? {} : { mode }),
				}),
			fetch: ({ directory }) => fetching(directory),
			stageChanges: ({ directory }) => acting(directory, service.stageChanges(directory)),
			commit: ({ directory, message }) => acting(directory, service.commit(directory, message)),
			push: ({ directory }) => acting(directory, service.push(directory)),
			pull: ({ directory }) => acting(directory, service.pull(directory)),
			originUrl: ({ directory }) => service.originUrl(directory),
			githubCliStatus: ({ force }) => service.githubCliStatus(force),
			workingTreeStats: ({ directory }) => service.workingTreeStats(directory),
		},
	}));
}

/** Announces a renamed copy branch to windows (to refetch) and the person (a toast, when kilo.shell is here). */
function announceBranchRenamed(
	sdk: PluginSdk,
	repository: DomainObjectProvider<typeof Repository>,
	directory: string,
	branch: string,
): void {
	repository.emit("worktree-branch-renamed", { directory, branch });
	void sdk.domainObjects
		.get(Notifications)
		?.methods.toast({ level: "success", title: `Branch renamed to ${branch}` })
		.catch(() => undefined);
}

function vcsOf(
	sdk: PluginSdk,
	service: GitService,
	repository: DomainObjectProvider<typeof Repository>,
	acting: Acting,
): VcsImplementation {
	return {
		available: () => service.available(),
		status: (directory) => service.status(directory),
		branches: (directory) => service.branches(directory),
		defaultBranch: (directory) => service.defaultBranch(directory),
		copies: (directory) => service.worktrees(directory),
		createCopy: ({ directory, baseBranch, branch }) =>
			service.createWorktree({
				workingDirectory: directory,
				...(baseBranch === undefined ? {} : { baseBranch }),
				...(branch === undefined ? {} : { branch }),
			}),
		resolveCopy: ({ directory, copy }) =>
			service.resolveWorktree({ workingDirectory: directory, directory: copy }),
		restoreCopy: async ({ copy, branch }) => {
			const result = await acting(copy, service.restoreWorktree({ path: copy, branch }));
			if (result.restored) repository.emit("worktree-restored", { directory: copy });
			return result;
		},
		removeCopy: ({ directory, deleteBranch }) =>
			service.removeWorktree({
				path: directory,
				...(deleteBranch === undefined ? {} : { deleteBranch }),
			}),
		renameCopyBranch: async ({ directory, currentBranch, requestedBranch }) => {
			const renamed = await acting(
				directory,
				service.renameWorktreeBranch({ path: directory, currentBranch, requestedBranch }),
			);
			if (renamed !== null) announceBranchRenamed(sdk, repository, directory, renamed.branch);
			return renamed;
		},
		hasCopyWork: (input) => service.hasWorktreeWork(input),
		isManagedBranch,
		linkAgentManagerSession: ({ directory, chatId, baseRef }) =>
			service.linkAgentManagerSession({
				path: directory,
				sessionId: chatId,
				...(baseRef === undefined ? {} : { baseRef }),
			}),
	};
}

/**
 * The repository area: one `GitService` (and its worktree manager) behind
 * three surfaces — the `kilo.work-sessions/vcs` contribution (a copy is a
 * git worktree), the `kilo.git/repository` domain object git's own UI uses,
 * and the `kilo-git` protocol streaming working-tree patches. Directories
 * are checked with kilo.work-sessions' `authorize` (rule `inside`, so
 * managed worktrees under `.kilo/worktrees` pass) on every renderer-reachable
 * path, failing closed while workspaces are absent; `vcs` callers are
 * main-process plugins. A successful copy branch rename is announced as
 * `worktree-branch-renamed` and toasted in the main window. Patch files still
 * in flight are swept on deactivate; normally the protocol stream releases
 * each one when it closes.
 */
export function activateRepository(sdk: PluginSdk, options: RepositoryOptions): RepositoryArea {
	const service = new GitService({
		logger: sdk.logger,
		environmentReady: () => environmentReady(sdk),
		workspaces: workspaceAccess(sdk),
		...(options.createClient === undefined ? {} : { createClient: options.createClient }),
	});
	const acting: Acting = (directory, action) => action.finally(() => options.onActed?.(directory));
	/** A throttled fetch changed nothing, so it isn't an action. */
	const fetching = async (directory: string) => {
		let ran = true;
		try {
			ran = await service.fetch(directory);
		} finally {
			if (ran) options.onActed?.(directory);
		}
	};
	const repository = provideRepository(sdk, service, acting, fetching);
	const vcs = vcsOf(sdk, service, repository, acting);
	sdk.extensions.implement(Vcs, "git", vcs);

	const unhandle = mainHost(sdk).protocol?.handle(
		GIT_PROTOCOL_SCHEME,
		createGitProtocolHandler({
			service,
			allowedOrigins: () => sdk.domainObjects.get(KernelApp)?.getState().rendererOrigins ?? [],
		}),
	);
	if (unhandle) sdk.onDispose(unhandle);
	sdk.onDispose(() => void service.dispose());

	return {
		vcs,
		repositorySource: {
			type: (directory) => service.repositoryType(directory),
			branch: (directory) => service.currentBranch(directory),
			details: async (directory) => {
				const [originUrl, branches] = await Promise.all([
					service.originUrl(directory),
					service.branches(directory),
				]);
				return { originUrl, defaultBranch: branches?.defaultBranch ?? null };
			},
			status: (directory) => service.status(directory),
			lines: (directory) => service.workingTreeStats(directory),
		},
		pullRequestSource: {
			snapshot: (directory) => service.pullRequestSnapshot(directory),
			snapshots: async (directories) =>
				(await service.pullRequestSnapshots(directories)).map(({ workingDirectory, snapshot }) => ({
					directory: workingDirectory,
					snapshot,
				})),
			branchSnapshot: ({ directory, branch }) =>
				service.branchPullRequestSnapshot(directory, branch),
			branchSnapshots: (branches) =>
				service.branchPullRequestSnapshots(
					branches.map(({ directory, branch }) => ({ workingDirectory: directory, branch })),
				),
			workBranch: (directory) => service.workBranch(directory),
			context: (directory, baseBranch) => service.pullRequestContext(directory, baseBranch),
			create: ({ directory, ...input }) =>
				service.createPullRequest({ workingDirectory: directory, ...input }),
		},
	};
}
