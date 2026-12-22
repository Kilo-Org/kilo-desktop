import { describe, expect, it } from "vitest";

import { branchEntryKey, workSessionPullRequestEntry, type PullRequestEntry } from ".";

const DIRECTORY = "/app";

function entry(branch: string, updatedAt: number): PullRequestEntry {
	return {
		updatedAt,
		snapshot: {
			identity: null,
			branch,
			repository: null,
			parentRepository: null,
			pullRequest: null,
			githubStatus: "ready",
		},
	};
}

describe("a work session's pull request lookup", () => {
	it("is the newer of the branch's own and the checkout's while the branch is checked out", () => {
		const lookup = (checkout: PullRequestEntry, own: PullRequestEntry) =>
			workSessionPullRequestEntry(
				{
					byDirectory: { [DIRECTORY]: checkout },
					byBranch: { [branchEntryKey(DIRECTORY, "task")]: own },
					sessionBranches: { s1: "task" },
				},
				{ id: "s1", branch: null },
				DIRECTORY,
			);
		const own = entry("task", 5);

		expect(lookup(entry("task", 9), own)?.updatedAt).toBe(9);
		expect(lookup(entry("task", 1), own)).toBe(own);
		expect(lookup(entry("another", 9), own)).toBe(own);
	});
});
