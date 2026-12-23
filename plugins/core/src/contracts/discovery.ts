import { z } from "zod";
import { defineDomainObject, method, type Account } from "@kilo-desktop/kernel";
import { modelRefSchema } from "./models";

export const discoverySource = z.enum(["slack", "jira"]);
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

export const discoveryEvidence = z.discriminatedUnion("source", [
	z.object({
		source: z.literal("slack"),
		url: slackUrl,
		linkedJiraUrl: jiraUrl.nullable().optional(),
	}),
	z.object({ source: z.literal("jira"), url: jiraUrl }),
]);
export const discoveryProposal = z.object({
	title: z.string().trim().min(1).max(120),
	why: z.string().trim().min(1).max(360),
	score: z.number().int().min(1).max(100),
	evidence: z.array(discoveryEvidence).min(1).max(6),
});
export type DiscoveryProposal = z.infer<typeof discoveryProposal>;
export const discoveryOutcome = sourceInput.extend({
	status: z.enum(["complete", "failed", "reconnect"]),
	label: z.string().optional(),
});
const request = z.object({
	id: z.string().uuid(),
	agentId: z.string().uuid(),
	sources: z
		.array(sourceInput.extend({ accountId: grant.shape.accountId, scopes: grant.shape.scopes }))
		.min(1)
		.max(2),
	instructions: z.string().max(8000),
	prior: z.array(discoveryProposal).max(10),
	model: modelRefSchema.optional(),
});
export type DiscoveryRequest = z.infer<typeof request>;
export const Discovery = defineDomainObject({
	id: "kilo.core/discovery",
	home: "main",
	homeCallersOnly: true,
	description: "Scoped MCP authorization and bounded read-only Kilo agent runs.",
	state: z.object({}),
	methods: {
		connect: method(sourceInput, grant),
		disconnect: method(sourceInput, z.undefined()),
		run: method(
			request,
			z.object({
				proposals: z.array(discoveryProposal).max(10),
				outcomes: z.array(discoveryOutcome),
			}),
		),
		cancel: method(z.object({ id: z.string() }), z.undefined()),
	},
	events: {
		proposal: z.object({ id: z.string(), proposal: discoveryProposal }),
		accessReduced: sourceInput.extend({ id: z.string(), scopes: grant.shape.scopes }),
	},
});
