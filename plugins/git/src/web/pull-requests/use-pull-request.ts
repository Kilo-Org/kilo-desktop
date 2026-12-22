import { useQuery } from "@tanstack/react-query";

import { useDomainObject, useDomainObjectState } from "@kilo-desktop/kernel/web";
import {
	Workspaces,
	type WorkSession,
	type Workspace,
} from "@kilo-desktop/plugin-work-sessions/contracts";

import {
	PullRequests,
	Repository,
	sharesCheckout,
	workSessionPullRequestEntry,
	type PullRequest,
	type PullRequestEntry,
	type PullRequestsState,
} from "../../contracts";
import { statusQuery } from "../shared/repository-queries";
import { visiblePullRequest, workSessionDirectory, type CheckedOutBranch } from "./select";

const NO_WORKSPACES: readonly Workspace[] = [];
const selectWorkspaces = (state: { workspaces: readonly Workspace[] }) => state.workspaces;

/** The directory a work session's pull request is looked up in. */
export function useWorkSessionDirectory(workSession: WorkSession): string | null {
	const workspaces = useDomainObjectState(Workspaces, selectWorkspaces) ?? NO_WORKSPACES;
	return workSessionDirectory(workSession, workspaces);
}

/** The last pull request lookup for `directory`. */
export function usePullRequestEntry(directory: string | null): PullRequestEntry | undefined {
	const select = (state: { byDirectory: Readonly<Record<string, PullRequestEntry>> }) =>
		directory ? state.byDirectory[directory] : undefined;
	return useDomainObjectState(PullRequests, select);
}

/**
 * The checked-out branch as the window's cached `status` of the directory
 * last saw it. Reads, but never fetches: one `git status` per work session row
 * would be wasteful, and only the open work session's header keeps it current.
 */
export function useCachedCheckedOutBranch(directory: string | null): CheckedOutBranch | undefined {
	const repository = useDomainObject(Repository);
	const { data, dataUpdatedAt } = useQuery({
		...statusQuery(repository, directory ?? ""),
		enabled: false,
	});
	return data ? { branch: data.currentBranch, observedAt: dataUpdatedAt } : undefined;
}

/**
 * A work session's pull request as its row and hover card show it. A copy's
 * agrees with the header, which shows what its directory has checked out; in a
 * shared checkout the header may show another work session's instead.
 */
export function useWorkSessionPullRequest(workSession: WorkSession): PullRequest | null {
	const directory = useWorkSessionDirectory(workSession);
	const select = (state: PullRequestsState) =>
		workSessionPullRequestEntry(state, workSession, directory);
	const entry = useDomainObjectState(PullRequests, select);
	const checkedOut = useCachedCheckedOutBranch(directory);
	return visiblePullRequest(entry, sharesCheckout(workSession) ? undefined : checkedOut);
}

/**
 * The branch a work session in a shared checkout last worked on: null when it
 * was only seen on the default one, undefined when not known (or a copy).
 */
export function useSessionBranch(workSession: WorkSession): string | null | undefined {
	const select = (state: PullRequestsState) =>
		sharesCheckout(workSession) ? state.sessionBranches[workSession.id] : undefined;
	return useDomainObjectState(PullRequests, select);
}
