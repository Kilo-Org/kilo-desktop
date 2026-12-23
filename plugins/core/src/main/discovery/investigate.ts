import { z } from "zod";
import {
	discoveryProposal,
	discoverySource,
	type DiscoverySource,
	type DiscoveryProposal,
	type DiscoveryRequest,
	type DiscoverySuggestion,
} from "../../contracts";
import type { Grant } from "./authorization";
import type { DiscoveryRunner, DiscoveryTool } from "./runner";
import type { openGateway } from "./gateway";

const resultSchema = z.object({
	proposals: z.array(discoveryProposal).max(10),
	outcomes: z
		.array(z.object({ source: discoverySource, status: z.enum(["complete", "failed"]) }))
		.max(2),
});
// One malformed suggestion must not discard the others, so each is validated on its own.
const reportSchema = resultSchema.extend({ proposals: z.array(z.unknown()).max(10) });
const citations = z.object({
	evidence: z.array(z.object({ source: discoverySource, url: z.string() })),
});
// Past maxReads the agent is told to finish with what it has. maxCalls stops one that won't.
const maxReads = 24;
const maxCalls = 48;
const REPORT_TOOL = "report_proposal";
const READ_LIMIT_REACHED =
	"Read limit reached, so this operation did not run. Do not call more read operations. Return your final result now using what you have already read, and report a source as failed if you could not finish checking it.";
const NOT_PUBLISHED =
	"Not published. The suggestion was malformed, or it cites a link that no read in this run returned, including links carried over from prior tasks. Read or search for the cited message or issue, then report it again with that exact link. Otherwise leave it out of your final result: a prior task you did not reread stays in Activity as it is.";
const linkWords = new Set(
	"https slack enterprise atlassian com net archives browse thread_ts cid".split(" "),
);

/** Keeps only a link's structure: it may name private workspaces, channels or issues. */
function linkShape(url: string) {
	return url.slice(0, 512).replace(/[^:/.?&=#]+/g, (word) => (linkWords.has(word) ? word : "x"));
}

export type Rejection = { reason: "malformed" | "unverified"; links: string[] };
type Gateway = Awaited<ReturnType<typeof openGateway>>;
interface Investigation {
	run: DiscoveryRunner;
	grant: (source: DiscoverySource) => Promise<Grant | null>;
	open: (source: DiscoverySource, grant: Grant, signal: AbortSignal) => Promise<Gateway>;
	publish: (proposal: DiscoverySuggestion) => void;
	reject: (rejection: Rejection) => void;
	refresh: (source: DiscoverySource, scopes: string[]) => void;
	trace: (name: string, failure?: string) => void;
	signal: AbortSignal;
}

/** The run owns its tool catalog and evidence ledger. Neither survives the session. */
export async function investigate(input: DiscoveryRequest, runtime: Investigation) {
	const connected = new Map<DiscoverySource, { gateway: Gateway; scopes: string[] }>();
	const revoked = new Set<DiscoverySource>();
	const reduced = new Set<DiscoverySource>();
	const budget = new AbortController();
	const signal = AbortSignal.any([runtime.signal, budget.signal]);
	const workspaceIds = new Set(input.workspaces.map(({ id }) => id));
	const refused: string[][] = [];
	let calls = 0;
	let reads = 0;
	const seen = (source: DiscoverySource, url: string) =>
		connected.get(source)?.gateway.hasEvidence(url) ?? false;
	/** Omitting a prior task resolves it only if the run reread it and never tried to keep it. */
	function uncheckedLinks() {
		// A refusal the agent followed up by reading everything it cited no longer counts.
		const known = (url: string) => seen("slack", url) || seen("jira", url);
		const unread = new Set(refused.filter((urls) => !urls.every(known)).flat());
		return input.prior
			.filter(
				({ evidence }) =>
					!evidence.some(({ source, url }) => seen(source, url)) ||
					evidence.some(({ url }) => unread.has(url)),
			)
			.flatMap(({ evidence }) => evidence.map(({ url }) => url));
	}
	function verified(proposal: DiscoveryProposal) {
		const slack = connected.get("slack")?.gateway;
		const threads = proposal.evidence.filter((e) => e.source === "slack");
		return proposal.evidence.every((item) => {
			const gateway = connected.get(item.source)?.gateway;
			if (!gateway?.checked() || gateway.revoked() || !gateway.hasEvidence(item.url)) return false;
			if (item.source === "slack") {
				if (item.linkedJiraUrl) return gateway.hasCrossLink(item.url, item.linkedJiraUrl);
				item.linkedJiraUrl = gateway.linkedIssue(item.url);
				return true;
			}
			return !threads.length || threads.some((thread) => slack?.hasCrossLink(thread.url, item.url));
		});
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
	async function withDetails(proposal: DiscoveryProposal): Promise<DiscoverySuggestion> {
		const evidence = proposal.evidence.map((item) => {
			if (item.source !== "jira") return item;
			const issue = connected.get("jira")?.gateway.issue(item.url);
			return issue ? { ...item, issue } : item;
		});
		for (const { source, url } of proposal.evidence) {
			if (source !== "slack") continue;
			const message = await connected.get(source)?.gateway.quote(url);
			if (message) return { ...proposal, evidence, message };
		}
		return { ...proposal, evidence };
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
		const tools: DiscoveryTool[] = [...connected.values()].flatMap(({ gateway }) => gateway.tools);
		if (!tools.length) throw new Error("No approved reads available.");
		tools.push({
			name: REPORT_TOOL,
			description:
				"Publish a verified suggestion in Activity. Include it again in your final shortlist. Does not count toward maxReads.",
			inputSchema: z.toJSONSchema(discoveryProposal),
			async execute(args) {
				const proposal = accept(args);
				if (!proposal) return NOT_PUBLISHED;
				const suggestion = await withDetails(proposal);
				signal.throwIfAborted();
				runtime.publish(suggestion);
				return "Published";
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
	let result: z.infer<typeof reportSchema> | undefined;
	const proposals: DiscoverySuggestion[] = [];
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
					prior: input.prior.filter((card) =>
						card.evidence.every((e) => connected.has(e.source) && !reduced.has(e.source)),
					),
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
		proposals.push(...(await Promise.all(accepted.map(withDetails))));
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
			!invalid.has(source);
		const label = gateway?.label();
		return {
			source,
			status: complete ? ("complete" as const) : ("failed" as const),
			...(label ? { label } : {}),
		};
	});
	return { outcomes, proposals, unchecked: uncheckedLinks() };
}
