import { z } from "zod";
import { defineDomainObject, method, type Account } from "@kilo-desktop/kernel";
import { modelRefSchema } from "./models";

export const discoverySource = z.enum(["slack", "jira", "github"]);
export type DiscoverySource = z.infer<typeof discoverySource>;

export function discoveryOwner(account: Account | null): string | null {
	return account && JSON.stringify([account.source, account.id, account.organization?.id ?? null]);
}

const grant = z.object({
	accountId: z.string().min(1),
	label: z.string(),
	scopes: z.array(z.string()),
});
const sourceInput = z.object({ source: discoverySource });
// Permalinks to replies and comments carry parameters. Evidence is keyed by the bare link.
const bareUrl = z.string().overwrite((url) => url.replace(/[?#].*$/s, ""));
const jiraUrl = bareUrl
	.max(512)
	.regex(/^https:\/\/[a-z0-9-]+\.atlassian\.net\/browse\/[A-Z][A-Z0-9_]*-\d+$/);
const slackUrl = bareUrl
	.max(512)
	.regex(/^https:\/\/[a-z0-9-]+(?:\.enterprise)?\.slack\.com\/archives\/[A-Z0-9]+\/p\d+$/);
// Links to a pull request's files or commits cite the pull request.
const githubUrl = bareUrl
	.overwrite((url) => url.replace(/(\/(?:pull|issues)\/\d+)\/.*$/s, "$1"))
	.max(512)
	.regex(/^https:\/\/github\.com\/[A-Za-z0-9-]+\/[\w.-]+\/(?:pull|issues)\/[1-9]\d*$/);

const slackEvidence = z.object({
	source: z.literal("slack"),
	url: slackUrl,
	linkedJiraUrl: jiraUrl.nullable().optional(),
	linkedGithubUrl: githubUrl.nullable().optional(),
});
const jiraEvidence = z.object({ source: z.literal("jira"), url: jiraUrl });
const githubEvidence = z.object({ source: z.literal("github"), url: githubUrl });
export const discoveryEvidence = z.discriminatedUnion("source", [
	slackEvidence,
	jiraEvidence,
	githubEvidence,
]);
/** Every link an item stands for: its own, then those its Slack message points at. */
export function evidenceLinks(item: z.infer<typeof discoveryEvidence>): string[] {
	if (item.source !== "slack") return [item.url];
	return [item.url, item.linkedJiraUrl, item.linkedGithubUrl].filter((url) => url != null);
}
/** Enough for one task to cover everything that needs the same action. */
export const MAX_EVIDENCE = 30;
export const discoveryProposal = z.object({
	title: z.string().trim().min(1).max(120),
	/** What the title and the quoted message don't say. Empty when they say it all. */
	why: z.string().trim().max(360),
	// The session draft's goal. A missing goal never drops a verified task.
	action: z.string().trim().min(1).max(40).catch("Start session"),
	/** The offered workspace the task belongs in; null when it needs none or none clearly fits. */
	workspaceId: z.string().nullable().catch(null),
	score: z.number().int().min(1).max(100),
	evidence: z.array(discoveryEvidence).min(1).max(MAX_EVIDENCE),
});
export type DiscoveryProposal = z.infer<typeof discoveryProposal>;
/** Copied by core from Slack's own response. The agent can choose which message, not its words. */
export const discoveryMessage = z.object({
	url: slackUrl,
	/** A channel name without its #, or the other people in a direct message. */
	conversation: z.string(),
	direct: z.boolean(),
	author: z.string(),
	avatar: z.string().startsWith("data:image/").optional(),
	/** Slack markup, with mentions labelled where the name is known. */
	text: z.string(),
});
export type DiscoveryMessage = z.infer<typeof discoveryMessage>;
/** Display fields from Jira, attached to the exact citation only after verification. */
const discoveryIssue = z.object({
	summary: z.string().min(1).max(512),
	description: z.string().max(2000).optional(),
	status: z.string().max(128).optional(),
	priority: z.string().max(128).optional(),
	assignee: z.string().max(128).optional(),
});
export type DiscoveryIssue = z.infer<typeof discoveryIssue>;
/** Display fields from GitHub, attached to the exact citation only after verification. */
const discoveryGithubItem = z.object({
	kind: z.enum(["pull-request", "issue"]),
	repository: z.string().max(256),
	number: z.number().int().positive(),
	title: z.string().min(1).max(512),
	state: z.enum(["open", "draft", "merged", "closed"]),
	author: z.string().max(128).optional(),
	description: z.string().max(2000).optional(),
	review: z.enum(["approved", "changes-requested", "review-required"]).optional(),
	checks: z.enum(["passing", "failing", "pending"]).optional(),
});
export type DiscoveryGithubItem = z.infer<typeof discoveryGithubItem>;
/** A verified proposal as Activity receives it. */
export const discoverySuggestion = discoveryProposal.extend({
	evidence: z
		.array(
			z.discriminatedUnion("source", [
				slackEvidence.extend({ message: discoveryMessage.optional() }),
				jiraEvidence.extend({ issue: discoveryIssue.optional() }),
				githubEvidence.extend({ item: discoveryGithubItem.optional() }),
			]),
		)
		.min(1)
		.max(MAX_EVIDENCE),
});
export type DiscoverySuggestion = z.infer<typeof discoverySuggestion>;
/** A prior task whose work a run found done. */
export const discoveryFinished = z.object({
	id: z.string(),
	/** What finished it. A missing reason never keeps finished work open. */
	reason: z.string().trim().min(1).max(200).catch("The work is done"),
});
export type DiscoveryFinished = z.infer<typeof discoveryFinished>;
export const discoveryOutcome = sourceInput.extend({
	status: z.enum(["complete", "failed", "reconnect"]),
	label: z.string().optional(),
	/** What the person can do about a failed check, when the source says. */
	message: z.string().optional(),
});
const request = z.object({
	id: z.string().uuid(),
	agentId: z.string().uuid(),
	sources: z
		.array(sourceInput.extend({ accountId: grant.shape.accountId, scopes: grant.shape.scopes }))
		.min(1)
		.max(discoverySource.options.length),
	instructions: z.string().max(8000),
	prior: z.array(discoveryProposal.extend({ id: z.string() })).max(10),
	/** What was already started, put off or done, so it isn't suggested again. */
	handled: z
		.array(sourceInput.extend({ url: z.string().max(512) }))
		.max(200)
		.optional(),
	/** Where a task could be worked on. Names only: the agent never sees paths. */
	workspaces: z
		.array(z.object({ id: z.string(), name: z.string(), folders: z.array(z.string()) }))
		.max(100),
	model: modelRefSchema.optional(),
});
export type DiscoveryRequest = z.infer<typeof request>;
export const Discovery = defineDomainObject({
	id: "kilo.core/discovery",
	home: "main",
	homeCallersOnly: true,
	description: "Scoped source authorization and bounded read-only Kilo agent runs.",
	state: z.object({}),
	methods: {
		connect: method(sourceInput, grant),
		disconnect: method(sourceInput, z.undefined()),
		run: method(
			request,
			z.object({
				proposals: z.array(discoverySuggestion).max(10),
				outcomes: z.array(discoveryOutcome),
				/** Links of prior tasks this run never reread, so leaving them out says nothing. */
				unchecked: z.array(z.string()).default([]),
				/** Prior tasks this run reread and found done, not merely left out. */
				finished: z.array(discoveryFinished).default([]),
			}),
		),
		cancel: method(z.object({ id: z.string() }), z.undefined()),
	},
	events: {
		proposal: z.object({ id: z.string(), proposal: discoverySuggestion }),
		accessReduced: sourceInput.extend({ id: z.string(), scopes: grant.shape.scopes }),
	},
});
