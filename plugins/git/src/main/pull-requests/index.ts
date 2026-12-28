import {
	KernelFlags,
	KernelWindows,
	mainHost,
	type DomainObjectContext,
	type DomainObjectHandle,
	type DomainObjectProvider,
	type PluginSdk,
} from "@kilo-desktop/kernel";
import { Chats } from "@kilo-desktop/plugin-core/contracts";
import {
	INACTIVE_SESSION_CLEANUP_RULE,
	isSessionCleanupRuleEnabled,
	SESSION_CLEANUP_FLAG,
	SessionCleanup,
	SessionCleanupRule,
	sessionCleanupRuleAction,
	WorkSessions,
	Workspaces,
	type WorkSession,
} from "@kilo-desktop/plugin-work-sessions/contracts";

import {
	branchEntryKey,
	branchPullRequestEntry,
	MAX_BATCHED_DIRECTORIES,
	PullRequests,
	Repositories,
	sharesCheckout,
	WorktreeCleanup,
	type GithubCliStatus,
	type PullRequest,
	type PullRequestSnapshot,
	type PullRequestsState,
} from "../../contracts";
import {
	primaryFolderByWorkspace,
	workSessionPullRequestDirectory,
	type DirectoryBranch,
	type PullRequestSource,
} from "../shared/pull-request-source";
import { PrStatusScheduler, type PrStatusLoadResult, type PrStatusTarget } from "./scheduler";
import {
	keepKeys,
	restoreEntries,
	restoreSessionBranches,
	withCreatedPullRequest,
	withSnapshot,
} from "./snapshots";

export { PrStatusScheduler } from "./scheduler";

export interface PullRequestsOptions {
	readonly source: PullRequestSource;
	readonly now?: () => number;
}

interface WindowReport {
	readonly directories: readonly string[];
	readonly visible: boolean;
	readonly workSessionId?: string | undefined;
}

interface BranchTarget extends DirectoryBranch {
	readonly active: boolean;
	readonly live: boolean;
}

/**
 * The `kilo.git/pull-requests` domain object: each work session's directory
 * and the pull request its checked-out branch has, kept current by one
 * `PrStatusScheduler` (origin's renderer poller, now shared by windows).
 *
 * - Targets are every work session with a workspace (archived ones too: their
 *   rows show the badge), at its copy or else the workspace's primary folder,
 *   one per directory.
 * - Work sessions sharing a checkout are told apart by the branch each last
 *   worked on (`sessionBranches`): the one checked out when the person sends
 *   it a message, when its turn ends (agents branch mid-turn) and when a pull
 *   request is created from it (unless the shared checkout then has another
 *   work session's branch, see `takesCreatedBranch`). The default branch never replaces a recorded
 *   one, so finishing a task by returning to `main` keeps its pull request.
 *   Each such branch is a target of its own, keyed by `branchEntryKey` where
 *   a directory's is its path, since the checkout may have moved on.
 * - Windows report what they show (`setActive`): the directories of their
 *   open work session, polled on the short interval (as is that work
 *   session's own branch in a shared checkout), and whether they are visible. Polling starts with the first visible window; afterwards every
 *   directory a live work session uses keeps its long interval while no
 *   window is visible (the short one pauses; archived-only directories wait),
 *   and becoming visible syncs every directory once. A closed
 *   window's report is dropped (`kernel/windows`).
 * - `create` makes a draft and records it here at once, so a window closing
 *   midway can't lose it.
 * - Lookups are silent: an unusable GitHub CLI only updates `githubStatus`
 *   and keeps the last snapshot ("unavailable", never backed off).
 * - Snapshots are kept in kv (`pull-requests`) and restored for a day, so rows
 *   show known pull requests at start; a directory, branch or work session
 *   no longer used is dropped once work sessions are known. Work session
 *   branches are kept there too, without the age limit.
 */
export function activatePullRequests(
	sdk: PluginSdk,
	options: PullRequestsOptions,
): DomainObjectProvider<typeof PullRequests> {
	const now = options.now ?? Date.now;
	const store = mainHost(sdk).storage.kv<{
		byDirectory: unknown;
		byBranch: unknown;
		sessionBranches: unknown;
	}>({
		namespace: "pull-requests",
		defaults: { byDirectory: {}, byBranch: {}, sessionBranches: {} },
	});
	const reports = new Map<string, WindowReport>();
	const visibilityListeners = new Set<() => void>();
	let targets: PrStatusTarget[] = [];
	let branchTargets: ReadonlyMap<string, DirectoryBranch> = new Map();
	/** The latest unfinished branch read per work session; ids are never reused, so a stale read can't pass for it. */
	const latestBranchRead = new Map<string, number>();
	let branchReadId = 0;
	let started = false;

	let prCtx: DomainObjectContext<typeof PullRequests> | undefined;
	const provider: DomainObjectProvider<typeof PullRequests> = sdk.domainObjects.provide(
		PullRequests,
		(ctx) => {
			prCtx = ctx;
			return {
				initialState: {
					byDirectory: restoreEntries(store.get("byDirectory"), now()),
					byBranch: restoreEntries(store.get("byBranch"), now()),
					sessionBranches: restoreSessionBranches(store.get("sessionBranches")),
					githubStatus: null,
				},
				methods: {
					setActive: ({ windowId, directories, visible, workSessionId }) => {
						const wasVisible = isVisible();
						reports.set(windowId, { directories, visible, workSessionId });
						updateTargets();
						if (!isVisible()) return;
						if (!started) {
							started = true;
							scheduler.start();
						} else if (!wasVisible) notifyVisibility();
					},
					refresh: ({ directory, settle }) => {
						void scheduler.request(directory, settle ?? false);
					},
					checkGithub: async ({ force }) => {
						const status = await options.source.githubStatus(force ?? false);
						setGithubStatus(status);
						return status;
					},
					context: ({ directory, baseBranch }) => options.source.context(directory, baseBranch),
					create: async ({ workSessionId, ...input }) => {
						const pullRequest = await options.source.create(input);
						const { directory, headBranch } = input;
						recordCreated(directory, headBranch, pullRequest, workSessionId);
						ctx.emit("created", {
							directory,
							pullRequest,
							...(workSessionId ? { workSessionId } : {}),
						});
						return pullRequest;
					},
				},
			};
		},
	);

	function isVisible(): boolean {
		return [...reports.values()].some((report) => report.visible);
	}
	function notifyVisibility(): void {
		for (const listener of visibilityListeners) listener();
	}

	/** Publishes and persists `patch`, unless it changes nothing. */
	function save(patch: Partial<Omit<PullRequestsState, "githubStatus">>): void {
		const state = prCtx!.state;
		const changed = Object.entries(patch).some(
			([key, value]) => state[key as keyof PullRequestsState] !== value,
		);
		if (!changed) return;
		prCtx!.setState({ ...state, ...patch });
		store.set(patch);
	}
	function setGithubStatus(status: GithubCliStatus): void {
		if (prCtx!.state.githubStatus?.status === status) return;
		prCtx!.setState({ ...prCtx!.state, githubStatus: { status, checkedAt: now() } });
	}

	/** Records the answer for a target: a directory's path or a branch's `branchEntryKey`. */
	function apply(key: string, snapshot: PullRequestSnapshot): PrStatusLoadResult {
		if (!targets.some((target) => target.directory === key)) return;
		if (snapshot.githubStatus !== "unsupported") setGithubStatus(snapshot.githubStatus);
		if (snapshot.githubStatus !== "ready" && snapshot.githubStatus !== "unsupported") {
			return "unavailable";
		}
		const field = branchTargets.has(key) ? "byBranch" : "byDirectory";
		save({ [field]: withSnapshot(provider.state[field], key, snapshot, now()) });
	}

	/** Shows a pull request just created for `branch` before GitHub's search finds it. */
	function recordCreated(
		directory: string,
		branch: string,
		pullRequest: PullRequest,
		workSessionId: string | undefined,
	): void {
		const { byDirectory, byBranch, sessionBranches } = prCtx!.state;
		const workSession = workSessions
			?.getState()
			.workSessions.find(({ id }) => id === workSessionId);
		const taken = workSession && takesCreatedBranch(workSession, directory, branch);
		// A read still running predates the pull request.
		if (taken) latestBranchRead.delete(workSession.id);
		const seed = (entries: typeof byDirectory, key: string) =>
			withCreatedPullRequest(entries, key, branch, pullRequest, now());
		save({
			byDirectory: seed(byDirectory, directory),
			// Seeded too, so its own lookup gets the same grace; dropped again if no one is on it.
			byBranch: seed(byBranch, branchEntryKey(directory, branch)),
			...(taken ? { sessionBranches: { ...sessionBranches, [workSession.id]: branch } } : {}),
		});
		updateTargets();
	}

	function recordSessionBranch(workSessionId: string, branch: string | null): void {
		const { sessionBranches } = prCtx!.state;
		const recorded = sessionBranches[workSessionId];
		if (branch === recorded || (branch === null && recorded !== undefined)) return;
		save({ sessionBranches: { ...sessionBranches, [workSessionId]: branch } });
		updateTargets();
	}

	/**
	 * Whether a pull request created from a work session's header makes its
	 * branch that work session's. The header acts on what the shared checkout
	 * has checked out, which may be another work session's branch, and a work
	 * session keeps the branch of a pull request it still has open.
	 */
	function takesCreatedBranch(
		workSession: WorkSession,
		directory: string,
		branch: string,
	): boolean {
		if (!sharesCheckout(workSession)) return false;
		const state = prCtx!.state;
		const recorded = state.sessionBranches[workSession.id];
		if (recorded === branch) return true;
		const allWorkspaces = workspaces?.getState().workspaces ?? [];
		const isAnothers = workSessions
			?.getState()
			.workSessions.some(
				(other) =>
					other.id !== workSession.id &&
					sharesCheckout(other) &&
					state.sessionBranches[other.id] === branch &&
					workSessionPullRequestDirectory(other, allWorkspaces) === directory,
			);
		if (isAnothers) return false;
		if (!recorded) return true;
		const own = branchPullRequestEntry(state, directory, recorded);
		return own?.snapshot.pullRequest?.state !== "open";
	}

	/** The work session a root chat belongs to; subagents work inside their root chat's turn. */
	function rootChatWorkSession(chatId: string): WorkSession | undefined {
		const chat = sdk.domainObjects.get(Chats)?.getState().chats[chatId];
		if (chat && chat.parentId !== null) return undefined;
		return workSessions
			?.getState()
			.workSessions.find(
				({ id, chatIds }) => id === chat?.workSessionId || chatIds.includes(chatId),
			);
	}

	/** Records the branch checked out where `chatId`'s work session works; the latest read wins. */
	async function observeSessionBranch(chatId: string): Promise<void> {
		const workSession = rootChatWorkSession(chatId);
		if (!workSession || !sharesCheckout(workSession)) return;
		const directory = workSessionPullRequestDirectory(
			workSession,
			workspaces?.getState().workspaces ?? [],
		);
		if (!directory) return;
		const read = ++branchReadId;
		latestBranchRead.set(workSession.id, read);
		// Not a readable repository: the last known branch stands.
		const branch = await options.source.workBranch(directory).catch(() => undefined);
		if (latestBranchRead.get(workSession.id) !== read) return;
		latestBranchRead.delete(workSession.id);
		if (branch !== undefined) recordSessionBranch(workSession.id, branch);
	}

	function shouldPollInBackground(): boolean {
		const cleanupEnabled =
			sdk.domainObjects.get(KernelFlags)?.getState().flags[SESSION_CLEANUP_FLAG]?.value === true;
		if (!cleanupEnabled) return false;
		const worktreeCleanup = sdk.domainObjects.get(WorktreeCleanup)?.getState();
		if (worktreeCleanup?.deleteMerged || worktreeCleanup?.deleteInactive) return true;
		const sessionCleanup = sdk.domainObjects.get(SessionCleanup)?.getState();
		if (!sessionCleanup) return false;
		const ruleContributions = sdk.extensions.list(SessionCleanupRule);
		if (
			sessionCleanupRuleAction(
				ruleContributions,
				"kilo.git/pull-request-merged",
				sessionCleanup,
			) !== "off" ||
			sessionCleanupRuleAction(
				ruleContributions,
				"kilo.git/pull-request-closed",
				sessionCleanup,
			) !== "off"
		) {
			return true;
		}
		return (
			sessionCleanupRuleAction(ruleContributions, INACTIVE_SESSION_CLEANUP_RULE, sessionCleanup) !==
				"off" &&
			isSessionCleanupRuleEnabled(ruleContributions, "kilo.git/pull-request-keep", sessionCleanup)
		);
	}

	const scheduler = new PrStatusScheduler({
		getTargets: () => targets,
		load: async (key) => {
			const branch = branchTargets.get(key);
			return apply(
				key,
				branch ? await options.source.branchSnapshot(branch) : await options.source.snapshot(key),
			);
		},
		loadMany: async (keys) => {
			const answers = new Map<string, PrStatusLoadResult>();
			const directories = keys.filter((key) => !branchTargets.has(key));
			const branches = keys.flatMap((key) => {
				const branch = branchTargets.get(key);
				return branch ? [{ key, branch }] : [];
			});
			for (let start = 0; start < directories.length; start += MAX_BATCHED_DIRECTORIES) {
				// One batch at a time bounds concurrent `gh` processes and GitHub API load.
				// react-doctor-disable-next-line react-doctor/async-await-in-loop
				const results = await options.source.snapshots(
					directories.slice(start, start + MAX_BATCHED_DIRECTORIES),
				);
				for (const { directory, snapshot } of results) {
					if (snapshot) answers.set(directory, apply(directory, snapshot));
				}
			}
			if (branches.length > 0) {
				// A failure leaves only the branches unanswered, for their own lookups.
				const snapshots = await options.source
					.branchSnapshots(branches.map(({ branch }) => branch))
					.catch(() => []);
				branches.forEach(({ key }, index) => {
					const snapshot = snapshots[index];
					if (snapshot) answers.set(key, apply(key, snapshot));
				});
			}
			return answers;
		},
		isVisible,
		shouldPollInBackground,
		subscribeVisibility: (listener) => {
			visibilityListeners.add(listener);
			return () => visibilityListeners.delete(listener);
		},
		now,
	});

	let workSessions: DomainObjectHandle<typeof WorkSessions> | null = null;
	let workspaces: DomainObjectHandle<typeof Workspaces> | null = null;

	/** Each work session directory, and whether a live (not archived) work session uses it. */
	function workSessionDirectories(): Map<string, boolean> {
		const allWorkspaces = workspaces?.getState().workspaces ?? [];
		const primaryFolders = primaryFolderByWorkspace(allWorkspaces);
		const directories = new Map<string, boolean>();
		for (const workSession of workSessions?.getState().workSessions ?? []) {
			const directory = workSessionPullRequestDirectory(workSession, allWorkspaces, primaryFolders);
			if (directory) {
				directories.set(directory, (directories.get(directory) ?? false) || !workSession.archived);
			}
		}
		return directories;
	}

	/**
	 * Each branch a work session in a shared checkout last worked on, whether a
	 * live one did, and whether a visible window shows one that did.
	 */
	function workSessionBranches(): Map<string, BranchTarget> {
		const shown = new Set(
			[...reports.values()].flatMap(({ visible, workSessionId }) =>
				visible && workSessionId ? [workSessionId] : [],
			),
		);
		const allWorkspaces = workspaces?.getState().workspaces ?? [];
		const primaryFolders = primaryFolderByWorkspace(allWorkspaces);
		const branches = new Map<string, BranchTarget>();
		for (const workSession of workSessions?.getState().workSessions ?? []) {
			const branch = prCtx!.state.sessionBranches[workSession.id];
			if (!branch || !sharesCheckout(workSession)) continue;
			const directory = workSessionPullRequestDirectory(workSession, allWorkspaces, primaryFolders);
			if (!directory) continue;
			const key = branchEntryKey(directory, branch);
			const known = branches.get(key);
			branches.set(key, {
				directory,
				branch,
				live: (known?.live ?? false) || !workSession.archived,
				active: (known?.active ?? false) || shown.has(workSession.id),
			});
		}
		return branches;
	}

	function updateTargets(): void {
		const shown = new Set(
			[...reports.values()].flatMap((report) => (report.visible ? report.directories : [])),
		);
		const directories = workSessionDirectories();
		const branches = workSessionBranches();
		branchTargets = branches;
		targets = [
			...[...directories].map(([directory, live]) => ({
				id: directory,
				directory,
				active: shown.has(directory),
				live,
			})),
			...[...branches].map(([key, { active, live }]) => ({
				id: key,
				directory: key,
				active,
				live,
			})),
		];
		if (targets.length === 0) return;
		const state = prCtx!.state;
		save({
			byDirectory: keepKeys(state.byDirectory, new Set(directories.keys())),
			byBranch: keepKeys(state.byBranch, new Set(branches.keys())),
			sessionBranches: keepKeys(
				state.sessionBranches,
				new Set(workSessions?.getState().workSessions.map(({ id }) => id)),
			),
		});
		// Before the first visible window, `start` loads every target at once.
		if (started) void scheduler.syncTargets(targets);
	}

	let stopWorkSessions = () => {};
	let stopWorkspaces = () => {};
	let stopWindows = () => {};
	let stopChats = () => {};
	let stopRepositories = () => {};
	prCtx!.onDispose(() => {
		stopChats();
		stopRepositories();
		stopWorkSessions();
		stopWorkspaces();
		stopWindows();
		scheduler.stop();
	});
	prCtx!.domainObjects.track(WorkSessions, {
		added: (handle) => {
			workSessions = handle;
			stopWorkSessions = handle.subscribe(updateTargets);
			updateTargets();
		},
		removed: () => {
			stopWorkSessions();
			workSessions = null;
		},
	});
	prCtx!.domainObjects.track(Workspaces, {
		added: (handle) => {
			workspaces = handle;
			stopWorkspaces = handle.subscribe(updateTargets);
			updateTargets();
		},
		removed: () => {
			stopWorkspaces();
			workspaces = null;
		},
	});
	prCtx!.domainObjects.track(Chats, {
		added: (handle) => {
			const stops = [
				handle.on("user-message", ({ chatId }) => void observeSessionBranch(chatId)),
				handle.on("turn-ended", ({ chatId }) => void observeSessionBranch(chatId)),
			];
			stopChats = () => stops.forEach((stop) => stop());
		},
		removed: () => stopChats(),
	});
	// Rows hide a pull request whose branch is no longer checked out, so don't wait for the next poll.
	prCtx!.domainObjects.track(Repositories, {
		added: (handle) => {
			stopRepositories = handle.on("branch-changed", ({ directory }) => {
				// While hidden, becoming visible looks everything up again.
				if (!started || !(isVisible() || shouldPollInBackground())) return;
				if (targets.some((target) => target.directory === directory)) {
					void scheduler.request(directory, false);
				}
			});
		},
		removed: () => stopRepositories(),
	});
	prCtx!.domainObjects.track(KernelWindows, {
		added: (windows) => {
			stopWindows = windows.subscribe(({ windows: open }) => {
				let pruned = false;
				for (const windowId of reports.keys()) {
					if (open[windowId]) continue;
					reports.delete(windowId);
					pruned = true;
				}
				if (pruned) updateTargets();
			});
		},
		removed: () => stopWindows(),
	});
	return provider;
}
