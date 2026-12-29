import { expect, it, vi } from "vitest";

import { GithubCliError, type GithubQuery, type GithubResponse } from "./github-cli";
import { openGithubGateway } from "./github-gateway";
import { ISSUE_QUERY, PULL_REQUEST_QUERY, SEARCH_QUERY } from "./github-queries";

const grant = { accountId: "7", label: "ada", scopes: [] };
const signal = new AbortController().signal;
const pull = {
	__typename: "PullRequest",
	url: "https://github.com/acme/app/pull/12",
	number: 12,
	title: "APP-12: Add export",
	body: "<!-- Describe your change -->\r\nAdds the export menu.",
	state: "OPEN",
	isDraft: false,
	updatedAt: "2026-12-28T10:00:00Z",
	author: { login: "grace" },
	repository: { nameWithOwner: "acme/app", isPrivate: true, viewerPermission: "READ" },
	reviewDecision: "CHANGES_REQUESTED",
	mergeable: "CONFLICTING",
	commits: { nodes: [{ commit: { statusCheckRollup: { state: "FAILURE" } } }] },
};
const issue = {
	__typename: "Issue",
	url: "https://github.com/acme/app/issues/3",
	number: 3,
	title: "Export is missing",
	body: `See ${pull.url}4`,
	state: "OPEN",
	updatedAt: "2026-12-27T10:00:00Z",
	author: null,
	repository: { nameWithOwner: "acme/app", isPrivate: true, viewerPermission: "READ" },
};
const found = (...nodes: unknown[]) => ({
	results: { issueCount: nodes.length, pageInfo: { hasNextPage: false, endCursor: null }, nodes },
});
const everything = { search: "is:open" };
const target = { owner: "acme", repo: "app", number: 12 };

async function open(
	answer: Partial<GithubResponse> | Error = {},
	viewer = 7,
	merged: Partial<GithubResponse> | Error = { data: found() },
) {
	const query = vi.fn<GithubQuery>(async (text, { search }) => {
		if (text.includes("viewer { databaseId"))
			return { data: { viewer: { databaseId: viewer, login: "ada" } }, errors: [] };
		const response = String(search).startsWith("is:pr is:merged author:@me") ? merged : answer;
		if (response instanceof Error) throw response;
		return { data: {}, errors: [], ...response };
	});
	const gateway = await openGithubGateway(grant, signal, query);
	const read = (name: string, args = {}) =>
		gateway.tools.find((tool) => tool.name === name)!.execute(args);
	return { gateway, query, read };
}

it("sends only queries, never a mutation", () => {
	for (const text of [ISSUE_QUERY, PULL_REQUEST_QUERY, SEARCH_QUERY]) {
		expect(text).toMatch(/^query\b/);
		expect(text).not.toMatch(/\bmutation\b/);
	}
});

it("searches with the type that understands OR, which the plain one answers with nothing", () => {
	expect(SEARCH_QUERY).toContain("type: ISSUE_ADVANCED");
});

it("returns compact results that say who was asked, and previews them from GitHub's own fields", async () => {
	const asked = {
		...pull,
		assignees: { nodes: [{ login: "ada" }] },
		labels: { nodes: [{ name: "export" }] },
		reviewRequests: {
			nodes: [
				{ requestedReviewer: { __typename: "User", login: "ada" } },
				{ requestedReviewer: { __typename: "Team", combinedSlug: "acme/web" } },
				{ requestedReviewer: null },
			],
		},
	};
	const { gateway, read } = await open({ data: found(asked, issue) });
	expect(gateway.checked()).toBe(false);
	const { untrusted, data } = JSON.parse(await read("github_search", everything));
	expect(untrusted).toBe(true);
	const { items, ...page } = JSON.parse(data);
	expect(page).toEqual({ you: "ada", total: 2 });
	expect(items[0]).toEqual({
		url: pull.url,
		title: pull.title,
		author: "grace",
		updated: "2026-12-28",
		assignees: ["ada"],
		labels: ["export"],
		reviewRequestedFrom: ["ada", "acme/web"],
		review: "changes-requested",
		checks: "failing",
		conflicts: true,
	});
	expect(gateway.checked()).toBe(true);
	expect(gateway.githubItem?.(pull.url)).toEqual({
		kind: "pull-request",
		repository: "acme/app",
		number: 12,
		title: pull.title,
		state: "open",
		author: "grace",
		description: "Adds the export menu.",
		review: "changes-requested",
		checks: "failing",
	});
	expect(gateway.githubItem?.(issue.url)).toMatchObject({ kind: "issue", state: "open" });
});

const fix = {
	...pull,
	url: "https://github.com/acme/app/pull/619",
	number: 619,
	title: "fix(shell): keep onboarding Exit setup clear of native window controls",
	state: "MERGED",
	mergedAt: "2026-12-28T20:36:25Z",
	author: { login: "ada" },
};

it("starts each run with the person's merged pull requests and when each merged", async () => {
	const { gateway } = await open({}, 7, { data: found(fix) });
	expect(JSON.parse(gateway.recentlyMerged!()!)).toMatchObject({
		total: 1,
		items: [{ url: fix.url, title: fix.title, merged: "2026-12-28T20:36:25Z" }],
	});
	expect(gateway.hasEvidence(fix.url)).toBe(true);
	expect(gateway.checked()).toBe(false);
});

it("says when a pull request in search results merged", async () => {
	const { read } = await open({ data: found(fix) });
	const { data } = JSON.parse(await read("github_search", everything));
	expect(JSON.parse(data).items[0]).toMatchObject({ state: "merged", merged: fix.mergedAt });
});

it("keeps checking GitHub when the merged pull requests can't be read, or only in part", async () => {
	const failed = await open({ data: found(pull) }, 7, new GithubCliError("failed"));
	expect(failed.gateway.recentlyMerged?.()).toBeUndefined();
	await failed.read("github_search", everything);
	expect(failed.gateway.checked()).toBe(true);
	const errors = [{ message: "Something went wrong" }];
	const { gateway } = await open({}, 7, { data: found(fix, null), errors });
	expect(JSON.parse(gateway.recentlyMerged!()!)).toMatchObject({ incomplete: true });
	expect(gateway.problem?.()).toBeUndefined();
});

it("passes the agent's own search as a value and says how to get the rest", async () => {
	const { results } = found(issue);
	const { query, read } = await open({
		data: {
			results: { ...results, issueCount: 90, pageInfo: { hasNextPage: true, endCursor: "c40" } },
		},
	});
	const search = 'repo:acme/app is:open "} mutation {"';
	const { data } = JSON.parse(await read("github_search", { search, after: "c0" }));
	expect(query).toHaveBeenLastCalledWith(SEARCH_QUERY, { search, after: "c0" }, signal);
	expect(JSON.parse(data)).toMatchObject({ total: 90, next: "c40" });
});

it("keeps only what is in repositories the person works in, or names them", async () => {
	const at = (number: number, isPrivate: boolean, viewerPermission: string | null, more = {}) => ({
		...issue,
		number,
		url: `https://github.com/acme/app/issues/${number}`,
		repository: { nameWithOwner: "acme/app", isPrivate, viewerPermission },
		...more,
	});
	const { gateway, read } = await open({
		data: found(
			at(1, true, "READ"),
			at(2, false, "TRIAGE"),
			at(3, false, "READ"),
			at(4, false, null),
			at(5, false, "READ", { assignees: { nodes: [{ login: "ada" }] } }),
			at(6, false, "READ", { author: { login: "ada" } }),
		),
	});
	const { data } = JSON.parse(await read("github_search", everything));
	const { items, leftOut } = JSON.parse(data);
	const numbers = items.map(({ url }: { url: string }) => Number(url.split("/").at(-1)));
	expect(numbers).toEqual([1, 2, 5, 6]);
	expect(leftOut).toBe(2);
	expect(gateway.hasEvidence(at(3, false, null).url)).toBe(false);
});

it("fits a full page of long items within one read", async () => {
	const many = Array.from({ length: 40 }, (_, index) => ({
		...pull,
		url: `${pull.url}${index}`,
		title: "Long title ".repeat(30),
		body: "Long body ".repeat(500),
		labels: { nodes: [{ name: "a rather long label" }, { name: "another long label" }] },
		reviewRequests: {
			nodes: [{ requestedReviewer: { combinedSlug: "acme-organization/platform-reviewers" } }],
		},
	}));
	const { read } = await open({ data: found(...many) });
	const { data } = JSON.parse(await read("github_search", everything));
	expect(JSON.parse(data).items).toHaveLength(40);
});

it("accepts as evidence only items GitHub returned, not links in their text", async () => {
	const { gateway, read } = await open({ data: found(issue) });
	expect(gateway.hasEvidence(issue.url)).toBe(false);
	await read("github_search", everything);
	expect(gateway.hasEvidence(issue.url)).toBe(true);
	expect(gateway.hasEvidence(`${pull.url}4`)).toBe(false);
});

it("shortens long comments and removes credentials from what the agent reads", async () => {
	const secret = `ghp_${"a".repeat(36)}`;
	const comments = { nodes: [{ body: `${secret} ${"x".repeat(5000)}` }] };
	const { read } = await open({ data: { repository: { item: { ...pull, comments } } } });
	const output = await read("github_read_pull_request", target);
	expect(output).not.toContain(secret);
	expect(output.length).toBeLessThan(4000);
});

it.each([
	["github_read_pull_request", { ...target, owner: "acme/other" }],
	["github_read_pull_request", { ...target, number: "12" }],
	["github_read_issue", { ...target, query: "mutation { x }" }],
	["github_search", { search: " " }],
	["github_search", { search: "is:open", first: 100 }],
])("rejects arguments outside %s's schema before asking GitHub", async (name, args) => {
	const { query, read } = await open();
	query.mockClear();
	await expect(read(name, args)).rejects.toThrow("Invalid discovery arguments");
	expect(query).not.toHaveBeenCalled();
});

it("says when single sign-on hides work, until the same search is whole", async () => {
	const { gateway, query, read } = await open({
		data: found(pull, null),
		errors: [{ type: "FORBIDDEN", message: "Resource protected by organization SAML enforcement" }],
	});
	expect(JSON.parse(await read("github_search", everything))).toMatchObject({ incomplete: true });
	expect(gateway.problem?.()).toMatch(/gh auth refresh/);
	expect(gateway.hasEvidence(pull.url)).toBe(true);
	query.mockResolvedValueOnce({ data: found(), errors: [] });
	await read("github_search", { search: "is:closed" });
	expect(gateway.problem?.()).toBeDefined();
	query.mockResolvedValueOnce({ data: found(pull), errors: [] });
	await read("github_search", everything);
	expect(gateway.problem?.()).toBeUndefined();
});

it("fails one missing item without giving up the source", async () => {
	const { gateway, read } = await open({ data: { repository: { item: null } } });
	await expect(read("github_read_issue", target)).rejects.toThrow("Discovery read failed");
	expect(gateway).toMatchObject({ problem: expect.any(Function) });
	expect(gateway.revoked()).toBe(false);
	expect(gateway.checked()).toBe(false);
});

it("asks to reconnect when the CLI switched accounts or signed out", async () => {
	await expect(open({}, 8)).rejects.toThrow("Reconnect required");
	const { gateway, read } = await open(new GithubCliError("signed-out"));
	await expect(read("github_search", everything)).rejects.toThrow("Reconnect required");
	expect(gateway.revoked()).toBe(true);
	const offline = await open(new GithubCliError("failed"));
	await expect(offline.read("github_search", everything)).rejects.toThrow("Discovery read failed");
	expect(offline.gateway.revoked()).toBe(false);
});
