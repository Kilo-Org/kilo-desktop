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
	MAX_BATCHED_DIRECTORIES,
	PullRequests,
	sharesCheckout,
	WorktreeCleanup,
	type GithubCliStatus,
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
 *   request is created from it. The default branch never replaces a recorded
 *   one, so finishing a task by returning to `main` keeps its pull request.
 *   Each such branch is a target of its own, keyed by `branchEntryKey` where
 *   a directory's is its path, since the checkout may have moved on.
 * - Windows report what they show (`setActive`): the directories of their
 *   open work session, polled on the short interval, and whether they are
 *   visible. Polling starts with the first visible window; afterwards every
 *   directory a live work session uses keeps its long interval while no
 *   window is visible (the short one pauses; archived-only directories wait),
 *   and becoming visible syncs every directory once. A closed
 *   window's report is dropped (`kernel/windows`).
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
	const branchReads = new Map<string, number>();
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
					setActive: ({ windowId, directories, visible }) => {
						const wasVisible = isVisible();
						reports.set(windowId, { directories, visible });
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
					recordCreated: ({ directory, branch, pullRequest, workSessionId }) => {
						save({
							byDirectory: withCreatedPullRequest(
								ctx.state.byDirectory,
								directory,
								branch,
								pullRequest,
								now(),
							),
						});
						const workSession = workSessions
							?.getState()
							.workSessions.find(({ id }) => id === workSessionId);
						if (workSession && sharesCheckout(workSession)) {
							recordSessionBranch(workSession.id, branch);
						}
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

	function recordSessionBranch(workSessionId: string, branch: string | null): void {
		const { sessionBranches } = prCtx!.state;
		const recorded = sessionBranches[workSessionId];
		if (branch === recorded || (branch === null && recorded !== undefined)) return;
		save({ sessionBranches: { ...sessionBranches, [workSessionId]: branch } });
		updateTargets();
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
		const read = (branchReads.get(workSession.id) ?? 0) + 1;
		branchReads.set(workSession.id, read);
		try {
			const branch = await options.source.workBranch(directory);
			if (branchReads.get(workSession.id) !== read) return;
			branchReads.delete(workSession.id);
			recordSessionBranch(workSession.id, branch);
		} catch {
			// Not a readable repository: the last known branch stands.
		}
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

	/** Each branch a work session in a shared checkout last worked on, and whether a live one did. */
	function workSessionBranches(): Map<string, DirectoryBranch & { readonly live: boolean }> {
		const allWorkspaces = workspaces?.getState().workspaces ?? [];
		const primaryFolders = primaryFolderByWorkspace(allWorkspaces);
		const branches = new Map<string, DirectoryBranch & { readonly live: boolean }>();
		for (const workSession of workSessions?.getState().workSessions ?? []) {
			const branch = prCtx!.state.sessionBranches[workSession.id];
			if (!branch || !sharesCheckout(workSession)) continue;
			const directory = workSessionPullRequestDirectory(workSession, allWorkspaces, primaryFolders);
			if (!directory) continue;
			const key = branchEntryKey(directory, branch);
			const live = (branches.get(key)?.live ?? false) || !workSession.archived;
			branches.set(key, { directory, branch, live });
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
			...[...branches].map(([key, { live }]) => ({ id: key, directory: key, active: false, live })),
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
	prCtx!.onDispose(() => {
		stopChats();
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
