import { z } from "zod";

import type { DiscoveryGithubItem } from "../../contracts";
import type { Grant } from "./authorization";
import type { DiscoveryGateway } from "./gateway";
import { clean, maxCharacters } from "./gateway-results";
import { githubViewer } from "./github-access";
import { GithubCliError, type GithubQuery, type GithubResponse } from "./github-cli";
import { ISSUE_QUERY, PULL_REQUEST_QUERY, SEARCH_QUERY } from "./github-queries";
import type { DiscoveryTool } from "./runner";

const SSO_PROBLEM =
	"An organization requires single sign-on. Run `gh auth refresh` in a terminal to include it, then check again.";
const PARTIAL_PROBLEM = "GitHub returned only some of your work. Try again.";
const MAX_TEXT = 1500;
/** As far back as the agent looks for requests, so a fix for any of them is included. */
const MERGED_WITHIN_MS = 7 * 86_400_000;

const named = <T extends z.ZodType>(node: T) => z.object({ nodes: z.array(node) }).nullish();
const itemSchema = z.object({
	__typename: z.enum(["PullRequest", "Issue"]),
	url: z.string().regex(/^https:\/\/github\.com\/[\w-]+\/[\w.-]+\/(?:pull|issues)\/\d+$/),
	number: z.number().int().positive(),
	title: z.string(),
	body: z.string().nullish(),
	state: z.enum(["OPEN", "CLOSED", "MERGED"]),
	updatedAt: z.string(),
	isDraft: z.boolean().nullish(),
	mergedAt: z.string().nullish(),
	mergeable: z.string().nullish(),
	viewerLatestReview: z.object({ state: z.string() }).nullish(),
	author: z.object({ login: z.string() }).nullish(),
	repository: z.object({
		nameWithOwner: z.string(),
		isPrivate: z.boolean().optional(),
		viewerPermission: z.string().nullish(),
	}),
	assignees: named(z.object({ login: z.string() })),
	labels: named(z.object({ name: z.string() })),
	reviewRequests: named(
		z.object({
			requestedReviewer: z
				.object({ login: z.string().optional(), combinedSlug: z.string().optional() })
				.nullish(),
		}),
	),
	reviewDecision: z.string().nullish(),
	commits: z
		.object({
			nodes: z.array(
				z.object({
					commit: z.object({ statusCheckRollup: z.object({ state: z.string() }).nullish() }),
				}),
			),
		})
		.nullish(),
});
type Item = z.infer<typeof itemSchema>;

const reviews: Record<string, DiscoveryGithubItem["review"]> = {
	APPROVED: "approved",
	CHANGES_REQUESTED: "changes-requested",
	REVIEW_REQUIRED: "review-required",
};
const checks: Record<string, DiscoveryGithubItem["checks"]> = {
	SUCCESS: "passing",
	FAILURE: "failing",
	ERROR: "failing",
	PENDING: "pending",
	EXPECTED: "pending",
};

function itemState({ state, isDraft }: Item): DiscoveryGithubItem["state"] {
	if (state === "MERGED") return "merged";
	if (state === "CLOSED") return "closed";
	return isDraft ? "draft" : "open";
}

function shorten(text: string, limit: number) {
	return text.length > limit ? `${text.slice(0, limit - 3)}...` : text;
}

/** Pull request templates hide their instructions in HTML comments. */
function describe(body: string | null | undefined) {
	const text = clean((body ?? "").replace(/<!--.*?-->/gs, "").replaceAll("\r\n", "\n"));
	return shorten(text.replace(/\n{3,}/g, "\n\n").trim(), 2000) || undefined;
}

function preview(item: Item): DiscoveryGithubItem {
	const { __typename: type, number, repository, title, author, body, reviewDecision } = item;
	const description = describe(body);
	const review = reviews[reviewDecision ?? ""];
	const check = checks[item.commits?.nodes.at(-1)?.commit.statusCheckRollup?.state ?? ""];
	return {
		kind: type === "Issue" ? "issue" : "pull-request",
		repository: repository.nameWithOwner,
		number,
		title: shorten(clean(title), 512) || `#${number}`,
		state: itemState(item),
		...(author && { author: author.login }),
		...(description && { description }),
		...(review && { review }),
		...(check && { checks: check }),
	};
}

/** Who was asked to review: people by login, teams as org/team. */
function reviewersOf({ reviewRequests }: Item) {
	return (reviewRequests?.nodes ?? []).flatMap(
		({ requestedReviewer: who }) => who?.login ?? who?.combinedSlug ?? [],
	);
}
const assigneesOf = ({ assignees }: Item) => (assignees?.nodes ?? []).map(({ login }) => login);

/** One line of the results: a whole page has to fit within what a read may return. */
function summarize(item: Item) {
	const { review, checks: check, state, author } = preview(item);
	const labels = (item.labels?.nodes ?? []).map(({ name }) => name);
	const assignees = assigneesOf(item);
	const reviewRequestedFrom = reviewersOf(item);
	return {
		url: item.url,
		title: shorten(item.title, 100),
		author,
		updated: item.updatedAt.slice(0, 10),
		...(state !== "open" && { state }),
		// To the second: a fix often merges on the day it was asked for.
		...(item.mergedAt && { merged: item.mergedAt }),
		...(assignees.length > 0 && { assignees }),
		...(labels.length > 0 && { labels }),
		...(reviewRequestedFrom.length > 0 && { reviewRequestedFrom }),
		...(review && { review }),
		...(check && { checks: check }),
		...(item.mergeable === "CONFLICTING" && { conflicts: true }),
		...(item.viewerLatestReview && { yourLastReview: item.viewerLatestReview.state }),
	};
}

/**
 * A search reaches all of public GitHub, where anyone can write text for an agent
 * to find. Keep what the person was let into, helps to look after, or is named on.
 */
function isTheirs(item: Item, login: string) {
	const { isPrivate, viewerPermission } = item.repository;
	return (
		isPrivate === true ||
		!["NONE", "READ"].includes(viewerPermission ?? "NONE") ||
		[item.author?.login, ...assigneesOf(item), ...reviewersOf(item)].includes(login)
	);
}

/** One long comment must not crowd the rest out of what the agent can read. */
function shortened(value: unknown): unknown {
	if (typeof value === "string") return shorten(value, MAX_TEXT);
	if (Array.isArray(value)) return value.map(shortened);
	if (value === null || typeof value !== "object") return value;
	return Object.fromEntries(Object.entries(value).map(([key, field]) => [key, shortened(field)]));
}

const target = z.strictObject({
	owner: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/),
	repo: z.string().regex(/^[\w.-]{1,100}$/),
	number: z.int().min(1).max(2_147_483_647),
});
const search = z.strictObject({
	search: z.string().trim().min(1).max(256),
	after: z.string().min(1).max(200).optional(),
});
type Read = {
	description: string;
	query: string;
	schema: typeof target | typeof search;
};
const SEARCH = "github_search";
const reads: Record<string, Read> = {
	[SEARCH]: {
		description:
			"Search pull requests and issues with GitHub's search syntax. @me is the signed-in person, whose login is returned as you; assignee, author, mentions, involves and review-requested accept it, and review-requested also matches requests to their teams, which involves does not. Other qualifiers include is, repo, org, label, no, draft, updated, merged and sort. Terms side by side must all match, so join alternatives, including several repos, with OR inside parentheses. Returns up to 40 at a time: total counts every match, next is the value to pass as after for more, and leftOut counts results from public repositories the person has no part in.",
		query: SEARCH_QUERY,
		schema: search,
	},
	github_read_pull_request: {
		description:
			"Read a pull request's reviews, review threads, comments and checks. For https://github.com/OWNER/REPO/pull/NUMBER.",
		query: PULL_REQUEST_QUERY,
		schema: target,
	},
	github_read_issue: {
		description:
			"Read an issue's assignees, labels and comments. For https://github.com/OWNER/REPO/issues/NUMBER.",
		query: ISSUE_QUERY,
		schema: target,
	},
};

const searchSchema = z.object({
	results: z
		.object({
			issueCount: z.number(),
			pageInfo: z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullish() }),
			nodes: z.array(z.unknown()),
		})
		.nullish(),
});
const readSchema = z.object({ repository: z.object({ item: z.unknown() }).nullish() });

/**
 * GitHub for one run. A link counts as evidence only once GitHub itself returned
 * that item, never because another item's text mentions it. Previews come from
 * the same response, so the agent chooses what to cite but not what it says.
 */
export async function openGithubGateway(
	grant: Grant,
	signal: AbortSignal,
	query: GithubQuery,
): Promise<DiscoveryGateway> {
	let revoked = false;
	let checked = false;
	/** Searches GitHub answered only in part. Repeating one successfully clears it. */
	const partial = new Map<string, string>();
	const items = new Map<string, DiscoveryGithubItem>();
	function fail(error?: unknown): never {
		if (error instanceof GithubCliError && error.reason !== "failed") revoked = true;
		throw new Error(revoked ? "Reconnect required" : "Discovery read failed");
	}
	const viewer = await githubViewer(query, signal).catch(fail);
	if (viewer.accountId !== grant.accountId) {
		revoked = true;
		fail();
	}

	function collect(data: GithubResponse["data"]) {
		const parsed = searchSchema.safeParse(data);
		if (!parsed.success) return undefined;
		const { issueCount: total = 0, pageInfo, nodes = [] } = parsed.data.results ?? {};
		const found = nodes.flatMap((node) => itemSchema.safeParse(node).data ?? []);
		const theirs = found.filter((item) => isTheirs(item, viewer.login));
		for (const item of theirs) items.set(item.url, preview(item));
		return { total, pageInfo, theirs, leftOut: found.length - theirs.length };
	}
	/**
	 * Read for every run instead of left to the agent, which has no reason to look for
	 * finished work. It only adds context, so failing to read it doesn't fail the source.
	 */
	async function readMerged() {
		const since = new Date(Date.now() - MERGED_WITHIN_MS).toISOString().slice(0, 10);
		const own = `is:pr is:merged author:@me merged:>=${since} sort:updated-desc`;
		const response = await query(SEARCH_QUERY, { search: own }, signal).catch(() => undefined);
		const found = response && collect(response.data);
		if (!found) return undefined;
		const { total, theirs } = found;
		return clean(
			JSON.stringify({
				since,
				total,
				...(response.errors.length > 0 && { incomplete: true }),
				items: theirs.map(({ url, title, mergedAt }) => ({
					url,
					title: shorten(title, 100),
					merged: mergedAt,
				})),
			}),
		);
	}
	const recentlyMerged = await readMerged();

	function readSearch(text: string, { data, errors }: GithubResponse) {
		partial.delete(text);
		if (errors.length) {
			const sso = errors.some(({ message }) => /SAML|single sign-on/i.test(message));
			partial.set(text, sso ? SSO_PROBLEM : PARTIAL_PROBLEM);
		}
		const found = collect(data);
		if (!found) return fail();
		const { total, pageInfo, theirs, leftOut } = found;
		return {
			you: viewer.login,
			total,
			...(pageInfo?.hasNextPage && { next: pageInfo.endCursor }),
			...(leftOut > 0 && { leftOut }),
			items: theirs.map(summarize),
		};
	}
	function readItem({ data }: GithubResponse) {
		const raw = readSchema.safeParse(data).data?.repository?.item;
		const item = itemSchema.safeParse(raw).data;
		if (!item) return fail();
		items.set(item.url, preview(item));
		return raw;
	}

	const tools = Object.entries(reads).map<DiscoveryTool>(
		([name, { description, query: text, schema }]) => ({
			name,
			description,
			inputSchema: z.toJSONSchema(schema, { io: "input" }),
			async execute(args) {
				if (signal.aborted || revoked) return fail();
				const parsed = schema.safeParse(args);
				if (!parsed.success) throw new Error("Invalid discovery arguments");
				const response = await query(text, parsed.data, signal).catch(fail);
				const data =
					"search" in parsed.data ? readSearch(parsed.data.search, response) : readItem(response);
				checked = true;
				const output = clean(JSON.stringify(shortened(data)));
				return JSON.stringify({
					source: "github",
					untrusted: true,
					...(response.errors.length > 0 && { incomplete: true }),
					data:
						output.length > maxCharacters
							? `${output.slice(0, maxCharacters)}\n[truncated]`
							: output,
				});
			},
		}),
	);
	return {
		tools,
		close: async () => {},
		checked: () => checked,
		revoked: () => revoked,
		problem: () => partial.values().next().value,
		label: () => viewer.login,
		hasEvidence: (url) => items.has(url),
		githubItem: (url) => items.get(url),
		recentlyMerged: () => recentlyMerged,
	};
}
