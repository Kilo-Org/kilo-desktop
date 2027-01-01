import { afterEach, describe, expect, it, vi } from "vitest";

import { definePlugin } from "@kilo-desktop/kernel";
import { SessionCleanupRule } from "@kilo-desktop/plugin-work-sessions/contracts";

import {
	branchEntryKey,
	PullRequests,
	type PullRequest,
	type PullRequestSnapshot,
} from "../../contracts";
import { activatePullRequests } from "../pull-requests";
import type { PullRequestSource } from "../shared/pull-request-source";
import { bootGitMain, stopGitMains, workSession } from "../test-boot";
import { activateSessionCleanupRules } from ".";

const WAIT = { timeout: 5_000 };
const DIRECTORY = "/app/.kilo/worktrees/fix";
const SESSION = workSession("wses_1", { directory: DIRECTORY, branch: "kilo/fix" });
const CHECKOUT_SESSION = workSession("wses_2");
/** Its copy has since checked out the pull request's branch. */
const SWITCHED_SESSION = workSession("wses_3", { directory: DIRECTORY, branch: "kilo/original" });
const CLOSED_AT = "2026-11-20T12:00:00Z";

const PULL_REQUEST: PullRequest = {
	number: 12,
	url: "https://github.com/acme/app/pull/12",
	title: "Fix login",
	baseBranch: "main",
	headBranch: "kilo/fix",
	state: "open",
	isDraft: false,
};

afterEach(stopGitMains);

/** `gh` answering for the copy only, changeable between lookups. */
class CopyPullRequest implements PullRequestSource {
	pullRequest: PullRequest = PULL_REQUEST;
	#snapshot(directory: string): PullRequestSnapshot {
		return {
			identity: null,
			branch: directory === DIRECTORY ? "kilo/fix" : "main",
			repository: "acme/app",
			parentRepository: null,
			pullRequest: directory === DIRECTORY ? this.pullRequest : null,
			githubStatus: "ready",
		};
	}
	async snapshot(directory: string) {
		return this.#snapshot(directory);
	}
	async snapshots(directories: readonly string[]) {
		return directories.map((directory) => ({ directory, snapshot: this.#snapshot(directory) }));
	}
	/** No session here shares a checkout's branch. */
	async workBranch() {
		return null;
	}
	async branchSnapshot(): Promise<PullRequestSnapshot> {
		throw new Error("No branch lookups in this test.");
	}
	async branchSnapshots() {
		return [];
	}
	async githubStatus() {
		return "ready" as const;
	}
	async context(): Promise<never> {
		throw new Error("No pull requests are created in this test.");
	}
	async create(): Promise<never> {
		throw new Error("No pull requests are created in this test.");
	}
}

describe("kilo.git's session-cleanup rules", () => {
	it("waits for a lookup, keeps a session with a pull request, and matches it once the pull request closes after its last message", async () => {
		const source = new CopyPullRequest();
		const host = await bootGitMain({
			entry: definePlugin({
				register: (sdk) => {
					activatePullRequests(sdk, { source });
					activateSessionCleanupRules(sdk);
				},
			}),
			core: null,
			workSessions: { workSessions: [SESSION, CHECKOUT_SESSION, SWITCHED_SESSION] },
		});
		const sdk = host.kernel.kernelSdk;
		const rule = (id: string) =>
			sdk.extensions
				.list(SessionCleanupRule)
				.find((contribution) => contribution.key === `kilo.git/${id}`)!;
		const evaluate = (id: string, session = SESSION, userActivityAt = 0) =>
			rule(id).implementation!.evaluate({ workSession: session, now: 0, userActivityAt });
		const checks = vi.fn();
		rule("pull-request-closed").implementation!.subscribe!(checks);
		expect(rule("pull-request-closed").metadata.configurable).toBe(true);
		expect(rule("pull-request-closed").metadata.defaultEnabled).toBe(false);
		expect(rule("pull-request-merged").metadata.defaultEnabled).toBe(false);
		expect(rule("pull-request-keep").metadata.parent).toBe("kilo.work-sessions/inactive");
		expect(rule("pull-request-pending").metadata.parent).toBe("kilo.git/pull-request-keep");
		expect(evaluate("pull-request-pending")).toEqual({ verdict: "keep" });

		const pullRequests = sdk.domainObjects.get(PullRequests)!;
		await pullRequests.methods.setActive({ windowId: "main", directories: [], visible: true });
		await vi.waitFor(() => expect(evaluate("pull-request-pending")).toBeNull(), WAIT);
		expect(evaluate("pull-request-keep")).toEqual({ verdict: "keep" });
		expect(evaluate("pull-request-keep", SWITCHED_SESSION)).toEqual({ verdict: "keep" });
		expect(evaluate("pull-request-keep", CHECKOUT_SESSION)).toBeNull();
		expect(evaluate("pull-request-closed")).toBeNull();

		source.pullRequest = { ...PULL_REQUEST, state: "closed", closedAt: CLOSED_AT };
		await pullRequests.methods.refresh({ directory: DIRECTORY });

		await vi.waitFor(
			() =>
				expect(evaluate("pull-request-closed")).toEqual({
					verdict: "match",
					reason: `pull-request:${PULL_REQUEST.url}:closed`,
				}),
			WAIT,
		);
		expect(evaluate("pull-request-closed", SESSION, Date.parse(CLOSED_AT) + 1)).toBeNull();
		expect(evaluate("pull-request-closed", SWITCHED_SESSION)).toBeNull();
		expect(evaluate("pull-request-merged")).toBeNull();
		expect(evaluate("pull-request-keep")).toBeNull();
		expect(checks).toHaveBeenCalled();

		// Workspace-less sessions are not polled by PullRequests and must not be vetoed forever.
		const orphan = { ...SESSION, id: "ws_orphan", workspaceId: null };
		expect(evaluate("pull-request-pending", orphan)).toBeNull();

		// Unchanged refreshes and duplicate subscriptions across rules do not amplify callbacks.
		checks.mockClear();
		rule("pull-request-merged").implementation!.subscribe!(checks);
		rule("pull-request-keep").implementation!.subscribe!(checks);
		rule("pull-request-pending").implementation!.subscribe!(checks);
		await pullRequests.methods.refresh({ directory: DIRECTORY });
		expect(checks).not.toHaveBeenCalled();

		source.pullRequest = { ...PULL_REQUEST, state: "merged", mergedAt: CLOSED_AT };
		await pullRequests.methods.refresh({ directory: DIRECTORY });
		await vi.waitFor(() => expect(checks).toHaveBeenCalledTimes(1), WAIT);
	});

	it("hears when a newer lookup changes which one a shared checkout's branch is read from", async () => {
		let provider: ReturnType<typeof activatePullRequests>;
		const host = await bootGitMain({
			entry: definePlugin({
				register: (sdk) => {
					provider = activatePullRequests(sdk, { source: new CopyPullRequest() });
					activateSessionCleanupRules(sdk);
				},
			}),
			core: null,
			workSessions: { workSessions: [CHECKOUT_SESSION] },
		});
		const entry = (pullRequest: PullRequest | null, updatedAt: number) => ({
			updatedAt,
			snapshot: {
				identity: null,
				branch: "task",
				repository: "acme/app",
				parentRepository: null,
				pullRequest,
				githubStatus: "ready" as const,
			},
		});
		const publish = (checkoutAt: number, ownAt: number) =>
			provider.setState({
				byDirectory: { "/app": entry(PULL_REQUEST, checkoutAt) },
				byBranch: { [branchEntryKey("/app", "task")]: entry(null, ownAt) },
				sessionBranches: { [CHECKOUT_SESSION.id]: "task" },
				githubStatus: null,
			});
		publish(1, 2);
		const keep = host.kernel.kernelSdk.extensions
			.list(SessionCleanupRule)
			.find((contribution) => contribution.key === "kilo.git/pull-request-keep")!.implementation!;
		const evaluate = () =>
			keep.evaluate({ workSession: CHECKOUT_SESSION, now: 0, userActivityAt: 0 });
		await vi.waitFor(() => expect(evaluate()).toBeNull(), WAIT);
		const heard = vi.fn();
		keep.subscribe!(heard);

		publish(3, 2);
		await vi.waitFor(() => expect(heard).toHaveBeenCalledTimes(1), WAIT);
		expect(evaluate()).toEqual({ verdict: "keep" });

		publish(5, 4);
		await host.kernel.flush();
		expect(heard).toHaveBeenCalledTimes(1);
	});
});
