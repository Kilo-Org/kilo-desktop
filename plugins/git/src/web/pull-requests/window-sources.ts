import type { AnyDomainObject, DomainObjectHandle, PluginSdk } from "@kilo-desktop/kernel";
import {
	WorkSessions,
	WorkSessionsView,
	WorkSessionNavigation,
	Workspaces,
	type WorkSession,
	type WorkSessionFacetSource,
	type WorkSessionPullRequestState,
	type Workspace,
} from "@kilo-desktop/plugin-work-sessions/contracts";

import { PullRequests, Repositories, workSessionPullRequestEntry } from "../../contracts";
import { workSessionDirectory } from "./select";

interface Watched<TDomain extends AnyDomainObject> {
	current(): DomainObjectHandle<TDomain> | null;
}

/** Follows a domain object's handle and state for the plugin's lifetime, calling `onChange` on either. */
function watch<TDomain extends AnyDomainObject>(
	sdk: PluginSdk,
	domainObject: TDomain,
	onChange: () => void,
): Watched<TDomain> {
	let handle: DomainObjectHandle<TDomain> | null = null;
	let stop: (() => void) | undefined;
	sdk.onDispose(
		sdk.domainObjects.track(domainObject, {
			added: (added) => {
				handle = added;
				stop = added.subscribe(onChange);
				onChange();
			},
			removed: () => {
				stop?.();
				handle = null;
				onChange();
			},
		}),
	);
	sdk.onDispose(() => stop?.());
	return { current: () => handle };
}

interface Sources {
	pullRequests: Watched<typeof PullRequests>;
	workSessions: Watched<typeof WorkSessions>;
	workspaces: Watched<typeof Workspaces>;
}

const NO_WORK_SESSIONS: readonly WorkSession[] = [];
const NO_WORKSPACES: readonly Workspace[] = [];

/**
 * The `pull-request` work session facet: each work session's pull request
 * state from `kilo.git/pull-requests`, for the session list's filter. Like
 * origin's projection it skips the header's "branch awaiting lookup" rule, so
 * right after a branch switch the filter can lag the row badge until the
 * lookup lands. Listeners hear only real changes.
 */
export function createPullRequestFacet(
	sdk: PluginSdk,
): WorkSessionFacetSource<WorkSessionPullRequestState> {
	const listeners = new Set<() => void>();
	let value: Readonly<Record<string, WorkSessionPullRequestState>> = {};
	// Filled in after every domain object is watched: watching calls `update` at once.
	const sources: Partial<Sources> = {};

	const update = () => {
		const pullRequests = sources.pullRequests?.current()?.getState();
		const folders = sources.workspaces?.current()?.getState().workspaces ?? NO_WORKSPACES;
		const next: Record<string, WorkSessionPullRequestState> = {};
		const workSessions =
			sources.workSessions?.current()?.getState().workSessions ?? NO_WORK_SESSIONS;
		for (const workSession of workSessions) {
			const directory = workSessionDirectory(workSession, folders);
			const entry =
				pullRequests && workSessionPullRequestEntry(pullRequests, workSession, directory);
			const state = entry?.snapshot.pullRequest?.state;
			if (state) next[workSession.id] = state;
		}
		const keys = Object.keys(next);
		if (keys.length === Object.keys(value).length && keys.every((id) => value[id] === next[id])) {
			return;
		}
		value = next;
		for (const listener of listeners) listener();
	};
	sources.pullRequests = watch(sdk, PullRequests, update);
	sources.workSessions = watch(sdk, WorkSessions, update);
	sources.workspaces = watch(sdk, Workspaces, update);
	update();

	return {
		get: () => value,
		subscribe(listener) {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
	};
}

/**
 * Tells main which work session this window has open, its directory, and
 * whether the window is visible, whenever any of them changes:
 * `kilo.git/repositories` keeps that directory's changes current, and
 * `kilo.git/pull-requests` polls its pull request on the short interval.
 */
export function reportShownDirectories(sdk: PluginSdk, windowId: string): void {
	const sources: Partial<
		Sources & {
			window: Watched<typeof WorkSessionNavigation>;
			repositories: Watched<typeof Repositories>;
		}
	> = {};
	/** Sends `input` unless `handle` already has it. */
	const reporter = <TDomain extends AnyDomainObject, Input>(
		send: (handle: DomainObjectHandle<TDomain>, input: Input) => Promise<unknown>,
	) => {
		let reported: { to: DomainObjectHandle<TDomain>; key: string } | null = null;
		return (handle: DomainObjectHandle<TDomain> | null | undefined, input: Input) => {
			const key = JSON.stringify(input);
			if (!handle || (reported?.to === handle && reported.key === key)) return;
			const sent = { to: handle, key };
			reported = sent;
			void send(handle, input).catch(() => {
				if (reported === sent) reported = null;
			});
		};
	};
	const reportRepositories = reporter<
		typeof Repositories,
		{ windowId: string; directories: string[]; visible: boolean }
	>((handle, input) => handle.methods.setShown(input));
	const reportPullRequests = reporter<
		typeof PullRequests,
		{ windowId: string; directories: string[]; visible: boolean; workSessionId?: string }
	>((handle, input) => handle.methods.setActive(input));

	const report = () => {
		const window = sources.window?.current()?.getState();
		// A work sessions view replaces the open work session on screen, while its plugin is there.
		const covered = sdk.extensions.list(WorkSessionsView).some(({ key }) => key === window?.view);
		const activeId = covered ? null : window?.activeWorkSessionId;
		const workSession = sources.workSessions
			?.current()
			?.getState()
			.workSessions.find(({ id }) => id === activeId);
		const folders = sources.workspaces?.current()?.getState().workspaces ?? NO_WORKSPACES;
		const directory = workSession ? workSessionDirectory(workSession, folders) : null;
		const shown = {
			windowId,
			directories: directory ? [directory] : [],
			visible: globalThis.document?.visibilityState !== "hidden",
		};
		reportRepositories(sources.repositories?.current(), shown);
		reportPullRequests(sources.pullRequests?.current(), {
			...shown,
			...(workSession ? { workSessionId: workSession.id } : {}),
		});
	};
	sources.window = watch(sdk, WorkSessionNavigation, report);
	sources.workSessions = watch(sdk, WorkSessions, report);
	sources.workspaces = watch(sdk, Workspaces, report);
	sources.repositories = watch(sdk, Repositories, report);
	sources.pullRequests = watch(sdk, PullRequests, report);
	sdk.extensions.subscribe(WorkSessionsView, report);
	report();
	globalThis.document?.addEventListener("visibilitychange", report);
	sdk.onDispose(() => globalThis.document?.removeEventListener("visibilitychange", report));
}
