import { describe, expect, it } from "vitest";

import {
	branchEntryKey,
	type PullRequest,
	type PullRequestEntry,
	type PullRequestsState,
} from "../../contracts";
import { workSession } from "../test-boot";
import {
	endingPullRequest,
	keepingPullRequest,
	keepUntilLookedUp,
	keepWithPullRequest,
	matchWhenPullRequest,
} from "./rules";

const COPY = "/app/.kilo/worktrees/fix";
const CHECKOUT = "/app";
const MERGED_AT = "2026-11-20T12:00:00Z";
const CLOSED_AT = "2026-11-20T12:00:00Z";

const PULL_REQUEST: PullRequest = {
	number: 7,
	url: "https://github.com/acme/app/pull/7",
	title: "Fix",
	baseBranch: "main",
	headBranch: "kilo/fix",
	state: "open",
	isDraft: false,
};

type PullRequestPatches = Record<string, Partial<PullRequest> | null>;

function entries(patches: PullRequestPatches): Record<string, PullRequestEntry> {
	return Object.fromEntries(
		Object.entries(patches).map(([key, pullRequest]) => [
			key,
			{
				snapshot: {
					identity: null,
					branch: pullRequest?.headBranch ?? "kilo/fix",
					repository: "acme/app",
					parentRepository: null,
					pullRequest: pullRequest ? { ...PULL_REQUEST, ...pullRequest } : null,
					githubStatus: "ready",
				},
				updatedAt: 0,
			},
		]),
	);
}

function stateWith(
	byDirectory: PullRequestPatches,
	{
		githubStatus = { status: "ready", checkedAt: 0 },
		byBranch = {},
		sessionBranches = {},
	}: {
		githubStatus?: PullRequestsState["githubStatus"];
		byBranch?: PullRequestPatches;
		sessionBranches?: PullRequestsState["sessionBranches"];
	} = {},
): PullRequestsState {
	return {
		byDirectory: entries(byDirectory),
		byBranch: entries(byBranch),
		sessionBranches,
		githubStatus,
	};
}

const inCopy = workSession("copy", { directory: COPY, branch: "kilo/fix" });
const otherBranch = workSession("other", { directory: COPY, branch: "kilo/other" });
const inCheckout = workSession("checkout", { directory: null, branch: null });

describe("session cleanup rules", () => {
	it("ends a copy only with its own branch's pull request, but keeps it with whatever it checked out", () => {
		const state = stateWith({ [COPY]: {} });

		expect(endingPullRequest(state, inCopy, COPY)?.number).toBe(7);
		expect(endingPullRequest(state, otherBranch, COPY)).toBeNull();
		expect(keepingPullRequest(state, inCopy, COPY)?.number).toBe(7);
		expect(keepingPullRequest(state, otherBranch, COPY)?.number).toBe(7);
		expect(endingPullRequest(state, inCopy, null)).toBeNull();
		expect(keepingPullRequest(state, inCopy, null)).toBeNull();
	});

	it("takes the pull request of the branch a session in a shared checkout last worked on", () => {
		const later = { number: 9, headBranch: "later" };
		const state = stateWith(
			{ [CHECKOUT]: later },
			{
				byBranch: { [branchEntryKey(CHECKOUT, "earlier")]: { number: 8, headBranch: "earlier" } },
				sessionBranches: { checkout: "earlier", other: "later", onMain: null },
			},
		);
		const as = (id: string) => ({ ...inCheckout, id });

		expect(endingPullRequest(state, as("checkout"), CHECKOUT)?.number).toBe(8);
		expect(keepingPullRequest(state, as("checkout"), CHECKOUT)?.number).toBe(8);
		expect(endingPullRequest(state, as("other"), CHECKOUT)?.number).toBe(9);
		expect(endingPullRequest(state, as("onMain"), CHECKOUT)).toBeNull();
		expect(keepingPullRequest(state, as("onMain"), CHECKOUT)).toBeNull();
	});

	it("never ends a session whose branch is unknown, but errs on keeping it", () => {
		const state = stateWith({ [CHECKOUT]: { number: 9, headBranch: "feature" } });

		expect(endingPullRequest(state, inCheckout, CHECKOUT)).toBeNull();
		expect(keepingPullRequest(state, inCheckout, CHECKOUT)?.number).toBe(9);
	});

	it("archives when the pull request ended after the person last worked in the session", () => {
		const before = Date.parse(MERGED_AT) - 1;
		const after = Date.parse(MERGED_AT) + 1;
		const merged = { ...PULL_REQUEST, state: "merged" as const, mergedAt: MERGED_AT };
		const closed = { ...PULL_REQUEST, state: "closed" as const, closedAt: CLOSED_AT };

		expect(matchWhenPullRequest("merged", merged, before)).toEqual({
			verdict: "match",
			reason: `pull-request:${PULL_REQUEST.url}:merged`,
		});
		expect(matchWhenPullRequest("closed", closed, before)?.verdict).toBe("match");
		expect(matchWhenPullRequest("merged", merged, after)).toBeNull();
		expect(matchWhenPullRequest("closed", merged, before)).toBeNull();
		expect(matchWhenPullRequest("merged", { ...merged, mergedAt: null }, before)).toBeNull();
		expect(matchWhenPullRequest("merged", PULL_REQUEST, before)).toBeNull();
	});

	it("keeps sessions with an open pull request, and directories not looked up while lookups can succeed", () => {
		expect(keepWithPullRequest(PULL_REQUEST)).toEqual({ verdict: "keep" });
		expect(keepWithPullRequest({ ...PULL_REQUEST, isDraft: true })).toEqual({ verdict: "keep" });
		expect(keepWithPullRequest({ ...PULL_REQUEST, state: "merged" })).toBeNull();
		expect(keepWithPullRequest({ ...PULL_REQUEST, state: "closed" })).toBeNull();
		expect(keepWithPullRequest(null)).toBeNull();

		expect(keepUntilLookedUp(stateWith({}), inCopy, COPY)).toEqual({ verdict: "keep" });
		expect(keepUntilLookedUp(stateWith({}, { githubStatus: null }), inCopy, COPY)).toEqual({
			verdict: "keep",
		});
		expect(keepUntilLookedUp(stateWith({ [COPY]: null }), inCopy, COPY)).toBeNull();
		expect(
			keepUntilLookedUp(
				stateWith({}, { githubStatus: { status: "unauthenticated", checkedAt: 0 } }),
				inCopy,
				COPY,
			),
		).toBeNull();
		expect(keepUntilLookedUp(stateWith({}), inCopy, null)).toBeNull();
	});

	it("waits for the lookup of a shared checkout session's own branch, if it has one", () => {
		const moved = { [CHECKOUT]: { headBranch: "later" } };
		const waiting = stateWith(moved, { sessionBranches: { checkout: "earlier" } });
		const answered = stateWith(moved, {
			sessionBranches: { checkout: "earlier" },
			byBranch: { [branchEntryKey(CHECKOUT, "earlier")]: null },
		});
		const onMain = stateWith({}, { sessionBranches: { checkout: null } });

		expect(keepUntilLookedUp(waiting, inCheckout, CHECKOUT)).toEqual({ verdict: "keep" });
		expect(keepUntilLookedUp(answered, inCheckout, CHECKOUT)).toBeNull();
		expect(keepUntilLookedUp(onMain, inCheckout, CHECKOUT)).toBeNull();
		expect(keepUntilLookedUp(stateWith({}), inCheckout, CHECKOUT)).toEqual({ verdict: "keep" });
	});
});
