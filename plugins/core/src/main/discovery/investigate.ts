import { z } from "zod";
import {
	discoveryFinished,
	discoveryProposal,
	discoverySource,
	type DiscoveryMessage,
	type DiscoverySource,
	type DiscoveryProposal,
	type DiscoveryRequest,
	type DiscoverySuggestion,
} from "../../contracts";
import type { Grant } from "./authorization";
import type { DiscoveryRunner, DiscoveryTool } from "./runner";
import type { DiscoveryGateway } from "./gateway";

type Evidence = DiscoveryProposal["evidence"][number];
const resultSchema = z.object({
	proposals: z
		.array(discoveryProposal)
		.max(10)
		.describe("Only suggestions report_proposals has not published. Normally empty."),
	outcomes: z
		.array(z.object({ source: discoverySource, status: z.enum(["complete", "failed"]) }))
		.max(discoverySource.options.length),
	finished: z
		.array(discoveryFinished)
		.max(10)
		.describe(
			"Tasks in prior, by id, whose work you confirmed in this run is done, by the person or anyone else: merged, resolved, answered or otherwise dealt with. Activity moves them to Done. Not tasks that are waiting, reassigned, gone quiet or less important, and not ones you suggest again because part of the work remains. Give as reason what finished it, in one phrase of at most 90 characters, such as 'Fixed by pull request #123'.",
		),
});
// One malformed entry must not discard the others, so each is validated on its own.
const reportSchema = resultSchema.extend({
	proposals: z.array(z.unknown()).max(10),
	finished: z.array(z.unknown()).catch([]),
});
/**
 * `waiting` is for the agent alone. Long reads push early results out of mind, so it
 * takes stock before it writes any task. Nothing reads, stores or enforces it.
 */
const batchSchema = z.object({
	waiting: z
		.array(
			z.object({
				what: z.string().describe("A kind of item and who it was asked of, in a few words"),
				count: z.number().int(),
				decision: z.string().describe("The task that covers them, or why they are left out"),
			}),
		)
		.describe(
			"Fill this in first. Everything your reads in every source showed waiting on the person or their groups, including results from early searches you did not follow up.",
		),
	proposals: z.array(discoveryProposal).min(1).max(10),
});
const batch = z.object({ proposals: z.array(z.unknown()).max(10) });
const citations = z.object({
	evidence: z.array(z.object({ source: discoverySource, url: z.string() })),
});
// Past maxReads the agent is told to finish with what it has. maxCalls stops one that won't.
const maxReads = 24;
const maxCalls = 48;
const REPORT_TOOL = "report_proposals";
const READ_LIMIT_REACHED =
	"Read limit reached, so this operation did not run. Do not call more read operations. Return your final result now using what you have already read, and report a source as failed if you could not finish checking it.";
const UNVERIFIED =
	"It cites a link that no read in this run returned, including links carried over from prior tasks. Read or search for the cited item, then report it again with that exact link. Otherwise leave it out: a prior task you did not reread stays in Activity as it is.";
const linkWords = new Set(
	"https slack enterprise atlassian github com net archives browse pull issues thread_ts cid".split(
		" ",
	),
);

/** Keeps only a link's structure: it may name private workspaces, channels or issues. */
function linkShape(url: string) {
	return url.slice(0, 512).replace(/[^:/.?&=#]+/g, (word) => (linkWords.has(word) ? word : "x"));
}

const sourceNames: Record<DiscoverySource, string> = {
	slack: "Slack",
	jira: "Jira",
	github: "GitHub",
};

export type Rejection = { reason: "malformed" | "unverified"; links: string[] };
interface Investigation {
	run: DiscoveryRunner;
	grant: (source: DiscoverySource) => Promise<Grant | null>;
	open: (source: DiscoverySource, grant: Grant, signal: AbortSignal) => Promise<DiscoveryGateway>;
	publish: (proposal: DiscoverySuggestion) => void;
	reject: (rejection: Rejection) => void;
	refresh: (source: DiscoverySource, scopes: string[]) => void;
	trace: (name: string, failure?: string) => void;
	signal: AbortSignal;
}

/** The run owns its tool catalog and evidence ledger. Neither survives the session. */
export async function investigate(input: DiscoveryRequest, runtime: Investigation) {
	const connected = new Map<DiscoverySource, { gateway: DiscoveryGateway; scopes: string[] }>();
	const revoked = new Set<DiscoverySource>();
	const reduced = new Set<DiscoverySource>();
	const budget = new AbortController();
	const signal = AbortSignal.any([runtime.signal, budget.signal]);
	const workspaceIds = new Set(input.workspaces.map(({ id }) => id));
	const refused: string[][] = [];
	/** Sources with a read that failed or was rejected, even if a later one made up for it. */
	const troubled = new Set<DiscoverySource>();
	/** Everything verified in this run by the links it cites, so a correction replaces the original. */
	const verifiedByLinks = new Map<string, DiscoverySuggestion>();
	let result: z.infer<typeof reportSchema> | undefined;
	let calls = 0;
	let reads = 0;
	const seen = (source: DiscoverySource, url: string) =>
		connected.get(source)?.gateway.hasEvidence(url) ?? false;
	const readable = ({ source }: { source: DiscoverySource }) =>
		connected.has(source) && !reduced.has(source);
	/** One message can be behind several tasks, so rereading it says nothing about their items. */
	function reread(evidence: Evidence[]) {
		const work = evidence.filter(({ source }) => source !== "slack");
		return work.length
			? work.every(({ source, url }) => seen(source, url))
			: evidence.some(({ source, url }) => seen(source, url));
	}
	/** Omitting or finishing a prior task counts only if the run reread it and never tried to keep it. */
	function reviewPrior() {
		// A refusal the agent followed up by reading everything it cited no longer counts.
		const known = (url: string) =>
			[...connected.values()].some(({ gateway }) => gateway.hasEvidence(url));
		const unread = new Set(refused.filter((urls) => !urls.every(known)).flat());
		const reviewed = new Set(
			input.prior
				.filter(({ evidence }) => reread(evidence) && !evidence.some(({ url }) => unread.has(url)))
				.map(({ id }) => id),
		);
		return {
			unchecked: input.prior
				.filter(({ id }) => !reviewed.has(id))
				.flatMap(({ evidence }) => evidence.map(({ url }) => url)),
			finished: (result?.finished ?? []).flatMap((raw) => {
				const { data } = discoveryFinished.safeParse(raw);
				return data && reviewed.has(data.id) ? [data] : [];
			}),
		};
	}
	function verified(proposal: DiscoveryProposal) {
		return proposal.evidence.every((item) => {
			const gateway = connected.get(item.source)?.gateway;
			if (!gateway?.checked() || gateway.revoked() || !gateway.hasEvidence(item.url)) return false;
			if (item.source === "slack") {
				// The agent also fills these in for items it matched itself. Only a real link merges cards.
				const linked = (url?: string | null) => !!url && !!gateway.hasCrossLink?.(item.url, url);
				if (!linked(item.linkedJiraUrl)) item.linkedJiraUrl = gateway.linkedIssue?.(item.url);
				if (!linked(item.linkedGithubUrl))
					item.linkedGithubUrl = gateway.linkedGithubItem?.(item.url);
			}
			return true;
		});
	}
	/** What the agent has to change for a refused suggestion to be accepted. */
	function whyRefused(raw: unknown) {
		const { error } = discoveryProposal.safeParse(raw);
		return error
			? `Malformed. ${error.issues.map(({ path, message }) => `${path.join(".")}: ${message}`).join("; ")}`
			: UNVERIFIED;
	}
	function accept(raw: unknown): DiscoveryProposal | null {
		const parsed = discoveryProposal.safeParse(raw);
		if (parsed.success && verified(parsed.data)) {
			const { workspaceId } = parsed.data;
			const known = workspaceId !== null && workspaceIds.has(workspaceId);
			return { ...parsed.data, workspaceId: known ? workspaceId : null };
		}
		const cited = citations.safeParse(raw).data?.evidence ?? [];
		refused.push(cited.map(({ url }) => url.replace(/[?#].*$/s, "")));
		runtime.reject({
			reason: parsed.success ? "unverified" : "malformed",
			links: cited.map(({ url }) => linkShape(url)),
		});
		return null;
	}
	const messages = new Map<string, DiscoveryMessage>();
	function withDetails(proposal: DiscoveryProposal): DiscoverySuggestion {
		const evidence = proposal.evidence.map((item) => {
			const gateway = connected.get(item.source)?.gateway;
			if (item.source === "jira") {
				const issue = gateway?.issue?.(item.url);
				return issue ? { ...item, issue } : item;
			}
			if (item.source === "github") {
				const details = gateway?.githubItem?.(item.url);
				return details ? { ...item, item: details } : item;
			}
			const message = messages.get(item.url);
			return message ? { ...item, message } : item;
		});
		return { ...proposal, evidence };
	}
	async function keep(proposals: DiscoveryProposal[], publish?: Investigation["publish"]) {
		const slack = connected.get("slack")?.gateway;
		// Several proposals may cite the same thread. Bound concurrent provider lookups,
		// keep report order, and let one unavailable quote fall back to its permalink.
		const urls = new Set<string>();
		for (const { evidence } of proposals) {
			for (const { source, url } of evidence) {
				if (source === "slack" && !messages.has(url)) urls.add(url);
			}
		}
		const pending = urls.values();
		async function quotePending() {
			for (const url of pending) {
				signal.throwIfAborted();
				if (!slack?.quote || slack.revoked()) return;
				const message = await slack.quote(url).catch(() => undefined);
				if (message?.url === url) messages.set(url, message);
			}
		}
		await Promise.all(Array.from({ length: Math.min(4, urls.size) }, quotePending));
		for (const proposal of proposals) {
			signal.throwIfAborted();
			const suggestion = withDetails(proposal);
			const links = suggestion.evidence.map(({ url }) => url).toSorted();
			verifiedByLinks.set(links.join(" "), suggestion);
			publish?.(suggestion);
		}
	}
	async function loadTools(): Promise<DiscoveryTool[]> {
		signal.throwIfAborted();
		await Promise.all(
			input.sources.map(async ({ source, accountId, scopes }) => {
				try {
					const grant = await runtime.grant(source);
					if (!grant || grant.accountId !== accountId) {
						revoked.add(source);
						return;
					}
					signal.throwIfAborted();
					const granted = new Set(grant.scopes);
					if (scopes.some((scope) => !granted.has(scope))) {
						reduced.add(source);
						runtime.refresh(source, grant.scopes);
					}
					const gateway = await runtime.open(source, grant, signal);
					connected.set(source, { gateway, scopes: grant.scopes });
				} catch (error) {
					if (error instanceof Error && error.message === "Reconnect required") revoked.add(source);
				}
			}),
		);
		signal.throwIfAborted();
		const tools = [...connected].flatMap(([source, { gateway }]) =>
			gateway.tools.map((tool): DiscoveryTool => ({
				...tool,
				execute: (args) =>
					tool.execute(args).catch((error: unknown) => {
						troubled.add(source);
						throw error;
					}),
			})),
		);
		if (!tools.length) throw new Error("No approved reads available.");
		tools.push({
			name: REPORT_TOOL,
			description:
				"Publish suggestions in Activity, all in one call when you can. Does not count toward maxReads. Published ones are done: do not repeat them in your final result.",
			inputSchema: z.toJSONSchema(batchSchema),
			async execute(args) {
				const { proposals } = batch.parse(args);
				const notPublished: { index: number; reason: string }[] = [];
				const accepted: DiscoveryProposal[] = [];
				for (const [index, raw] of proposals.entries()) {
					const proposal = accept(raw);
					if (!proposal) {
						notPublished.push({ index, reason: whyRefused(raw) });
						continue;
					}
					accepted.push(proposal);
				}
				await keep(accepted, runtime.publish);
				return JSON.stringify({
					published: accepted.length,
					...(notPublished.length > 0 && { notPublished }),
				});
			},
		});
		return tools.map((tool) => ({
			...tool,
			async execute(args) {
				signal.throwIfAborted();
				if (++calls > maxCalls) {
					budget.abort(new Error("Discovery tool call limit reached."));
					signal.throwIfAborted();
				}
				if (tool.name !== REPORT_TOOL && ++reads > maxReads) return READ_LIMIT_REACHED;
				runtime.trace(tool.name);
				try {
					return await tool.execute(args);
				} catch (error) {
					runtime.trace(tool.name, error instanceof Error ? error.message : "Unknown failure");
					throw error;
				}
			},
		}));
	}
	const invalid = new Set<DiscoverySource>();
	try {
		const output = await runtime.run({
			system: input.instructions,
			loadTools,
			signal,
			schema: z.toJSONSchema(resultSchema),
			...(input.model ? { model: input.model } : {}),
			prompt: () =>
				JSON.stringify({
					agentId: input.agentId,
					runId: input.id,
					now: new Date().toISOString(),
					maxReads,
					workspaces: input.workspaces,
					approved: [...connected].map(([source, { scopes }]) => ({ source, scopes })),
					recentlyMerged: connected.get("github")?.gateway.recentlyMerged?.(),
					prior: input.prior.filter((card) => card.evidence.every(readable)),
					handled: input.handled?.filter(readable).map(({ url }) => url),
				}),
		});
		signal.throwIfAborted();
		result = reportSchema.parse(output);
		const accepted = result.proposals.flatMap((raw) => {
			const proposal = accept(raw);
			if (proposal) return [proposal];
			const cited = citations.safeParse(raw).data?.evidence;
			for (const { source } of cited?.length ? cited : input.sources) invalid.add(source);
			return [];
		});
		await keep(accepted);
	} catch (error) {
		if (!revoked.size && ![...connected.values()].some((item) => item.gateway.revoked()))
			throw error;
	} finally {
		budget.abort();
		await Promise.allSettled([...connected.values()].map(({ gateway }) => gateway.close()));
	}
	const outcomes = input.sources.map(({ source }) => {
		const gateway = connected.get(source)?.gateway;
		if (revoked.has(source) || gateway?.revoked()) return { source, status: "reconnect" as const };
		const reports = result?.outcomes.filter((o) => o.source === source);
		const complete =
			reports?.length === 1 &&
			reports[0]?.status === "complete" &&
			gateway?.checked() &&
			!gateway.problem?.() &&
			!invalid.has(source);
		const label = gateway?.label();
		const incomplete = troubled.has(source)
			? `Some ${sourceNames[source]} requests failed, so results may be incomplete. Try again.`
			: undefined;
		const message = gateway?.problem?.() ?? (complete ? undefined : incomplete);
		return {
			source,
			status: complete ? ("complete" as const) : ("failed" as const),
			...(label ? { label } : {}),
			...(message ? { message } : {}),
		};
	});
	const proposals = [...verifiedByLinks.values()]
		.toSorted((a, b) => b.score - a.score)
		.slice(0, 10);
	return { outcomes, proposals, ...reviewPrior() };
}
