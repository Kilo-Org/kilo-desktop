import { z } from "zod";
import {
	discoveryProposal,
	discoverySource,
	type DiscoverySource,
	type DiscoveryProposal,
	type DiscoveryRequest,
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
	publish: (proposal: DiscoveryProposal) => void;
	reject: (rejection: Rejection) => void;
	refresh: (source: DiscoverySource, scopes: string[]) => void;
	trace: (name: string) => void;
	signal: AbortSignal;
}

/** The run owns its tool catalog and evidence ledger. Neither survives the session. */
export async function investigate(input: DiscoveryRequest, runtime: Investigation) {
	const connected = new Map<DiscoverySource, { gateway: Gateway; scopes: string[] }>();
	const revoked = new Set<DiscoverySource>();
	const reduced = new Set<DiscoverySource>();
	const budget = new AbortController();
	const signal = AbortSignal.any([runtime.signal, budget.signal]);
	let calls = 0;
	let reads = 0;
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
		if (parsed.success && verified(parsed.data)) return parsed.data;
		const cited = citations.safeParse(raw).data?.evidence ?? [];
		runtime.reject({
			reason: parsed.success ? "unverified" : "malformed",
			links: cited.map(({ url }) => linkShape(url)),
		});
		return null;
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
				"Publish a verified suggestion in Home. Include it again in your final shortlist. Does not count toward maxReads.",
			inputSchema: z.toJSONSchema(discoveryProposal),
			async execute(args) {
				const proposal = accept(args);
				if (!proposal) throw new Error("Evidence not verified.");
				runtime.publish(proposal);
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
				return tool.execute(args);
			},
		}));
	}
	let result: z.infer<typeof reportSchema> | undefined;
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
					approved: [...connected].map(([source, { scopes }]) => ({ source, scopes })),
					prior: input.prior.filter((card) =>
						card.evidence.every((e) => connected.has(e.source) && !reduced.has(e.source)),
					),
				}),
		});
		signal.throwIfAborted();
		result = reportSchema.parse(output);
	} catch (error) {
		if (!revoked.size && ![...connected.values()].some((item) => item.gateway.revoked()))
			throw error;
	} finally {
		budget.abort();
		await Promise.allSettled([...connected.values()].map(({ gateway }) => gateway.close()));
	}
	const invalid = new Set<DiscoverySource>();
	const proposals = (result?.proposals ?? []).flatMap((raw) => {
		const proposal = accept(raw);
		if (proposal) return [proposal];
		const cited = citations.safeParse(raw).data?.evidence;
		for (const { source } of cited?.length ? cited : input.sources) invalid.add(source);
		return [];
	});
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
	return { outcomes, proposals };
}
