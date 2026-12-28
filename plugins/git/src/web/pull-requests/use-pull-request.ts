import { useDomainObjectState } from "@kilo-desktop/kernel/web";
import {
	Workspaces,
	type WorkSession,
	type Workspace,
} from "@kilo-desktop/plugin-work-sessions/contracts";

import {
	PullRequests,
	sharesCheckout,
	workSessionPullRequestEntry,
	type PullRequest,
	type PullRequestEntry,
	type PullRequestsState,
} from "../../contracts";
import { useKnownRepository } from "../shared/use-repository";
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

/** The branch checked out in `directory`, and when it was read. */
export function useCheckedOutBranch(directory: string | null): CheckedOutBranch | undefined {
	const repository = useKnownRepository(directory);
	if (repository?.kind !== "regular") return undefined;
	return { branch: repository.branch ?? undefined, observedAt: repository.observedAt };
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
	const checkedOut = useCheckedOutBranch(directory);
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
