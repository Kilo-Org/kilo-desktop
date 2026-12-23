import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { z } from "zod";
import type { DiscoveryRequest, DiscoverySource } from "../../contracts";
import { investigate } from "./investigate";
import type { DiscoveryRunner } from "./runner";

const request: DiscoveryRequest = {
	id: randomUUID(),
	agentId: randomUUID(),
	instructions: "Find work",
	sources: [{ source: "jira", accountId: "jira-1", scopes: [] }],
	prior: [],
};
const issue = "https://work.atlassian.net/browse/TASK-12";
const proposal = {
	title: "Review the migration",
	why: "The blocker was removed",
	score: 60,
	evidence: [{ source: "jira", url: issue }],
};
const outcomes = [{ source: "jira", status: "complete" }];

function setup(run: DiscoveryRunner, source: DiscoverySource = "jira", link = issue) {
	const execute = vi.fn(async () => "result");
	const open = vi.fn(async () => ({
		tools: [
			{
				name: "jira_read",
				description: "Read an issue",
				inputSchema: z.toJSONSchema(z.object({})),
				execute,
			},
		],
		checked: () => execute.mock.calls.length > 0,
		revoked: () => false,
		hasEvidence: (url: string) => url === link,
		hasCrossLink: () => false,
		linkedIssue: () => undefined,
		label: () => undefined,
		close: async () => {},
	}));
	const publish = vi.fn();
	const reject = vi.fn();
	return {
		open,
		execute,
		publish,
		reject,
		check: () =>
			investigate(
				{ ...request, sources: [{ source, accountId: "account-1", scopes: [] }] },
				{
					run,
					open,
					publish,
					reject,
					signal: new AbortController().signal,
					trace: () => {},
					refresh: vi.fn(),
					grant: async () => ({
						accountId: "account-1",
						label: "Account",
						token: "private-token",
						scopes: [],
					}),
				},
			),
	};
}

it("does not contact a provider when the Kilo agent is unavailable", async () => {
	const { check, open } = setup(async () => {
		throw new Error("no agent");
	});
	await expect(check()).rejects.toThrow();
	expect(open).not.toHaveBeenCalled();
});

it("excludes previous private work before the model sees a reduced grant", async () => {
	const privateCard = {
		...proposal,
		evidence: [
			{ source: "slack" as const, url: "https://team.slack.com/archives/D12/p1234567890123456" },
		],
	};
	const scopes = ["search:read.public"];
	const refresh = vi.fn();
	const { open } = setup(async () => {});
	const result = await investigate(
		{
			...request,
			sources: [{ source: "slack", accountId: "slack-1", scopes: [...scopes, "search:read.im"] }],
			prior: [privateCard],
		},
		{
			signal: new AbortController().signal,
			trace: vi.fn(),
			publish: vi.fn(),
			reject: vi.fn(),
			open,
			refresh,
			grant: async () => ({ token: "token", accountId: "slack-1", label: "Workspace", scopes }),
			async run({ loadTools, prompt }) {
				const tools = await loadTools();
				expect(JSON.parse(prompt()).prior).toEqual([]);
				await tools[0]!.execute({});
				return { proposals: [], outcomes: [{ source: "slack", status: "complete" }] };
			},
		},
	);
	expect(refresh).toHaveBeenCalledWith("slack", scopes);
	expect(result.outcomes[0]?.status).toBe("complete");
});

it("publishes only proposals backed by a successful read from this run", async () => {
	const { check, publish } = setup(async ({ loadTools, prompt }) => {
		const tools = await loadTools();
		expect(prompt()).not.toContain("private-token");
		const report = tools.find((tool) => tool.name === "report_proposal")!;
		await expect(report.execute(proposal)).rejects.toThrow();
		await tools.find((tool) => tool.name === "jira_read")!.execute({});
		await report.execute(proposal);
		return { proposals: [proposal], outcomes };
	});
	await expect(check()).resolves.toMatchObject({ proposals: [proposal], outcomes });
	expect(publish.mock.calls).toEqual([[proposal]]);
});

it("does not accept unsupported citations or a quiet report without a substantive read", async () => {
	const quiet = setup(async ({ loadTools }) => {
		await loadTools();
		return { proposals: [], outcomes };
	});
	const fabricated = setup(async ({ loadTools }) => {
		const tools = await loadTools();
		await tools[0]!.execute({});
		return {
			proposals: [{ ...proposal, evidence: [{ source: "jira", url: issue + "3" }] }],
			outcomes,
		};
	});
	const failed = { outcomes: [{ source: "jira", status: "failed" }], proposals: [] };
	await expect(quiet.check()).resolves.toEqual(failed);
	await expect(fabricated.check()).resolves.toEqual(failed);
});

it("refuses reads past the limit, even concurrent ones, but keeps what the agent found", async () => {
	const { check, execute, publish } = setup(async ({ loadTools }) => {
		const tools = await loadTools();
		const reads = await Promise.all(Array.from({ length: 30 }, () => tools[0]!.execute({})));
		expect(reads.filter((text) => /read limit reached/i.test(text))).toHaveLength(6);
		await tools.find((tool) => tool.name === "report_proposal")!.execute(proposal);
		return { proposals: [proposal], outcomes };
	});
	await expect(check()).resolves.toEqual({ proposals: [proposal], outcomes });
	expect(execute).toHaveBeenCalledTimes(24);
	expect(publish).toHaveBeenCalledTimes(1);
});

it("does not spend the read limit on publishing suggestions", async () => {
	const { check, execute } = setup(async ({ loadTools }) => {
		const tools = await loadTools();
		const report = tools.find((tool) => tool.name === "report_proposal")!;
		await tools[0]!.execute({});
		for (let i = 0; i < 10; i++) await report.execute(proposal);
		for (let i = 0; i < 23; i++) await tools[0]!.execute({});
		return { proposals: [proposal], outcomes };
	});
	await expect(check()).resolves.toMatchObject({ outcomes });
	expect(execute).toHaveBeenCalledTimes(24);
});

it("stops an agent that keeps calling tools after the read limit", async () => {
	const { check, execute } = setup(async ({ loadTools }) => {
		const tools = await loadTools();
		await Promise.allSettled(Array.from({ length: 60 }, () => tools[0]!.execute({})));
		return { proposals: [], outcomes };
	});
	await expect(check()).rejects.toThrow("Discovery tool call limit reached");
	expect(execute).toHaveBeenCalledTimes(24);
});

it.each([
	[
		"https://team.slack.com/archives/C123/p1792000000000100",
		"?thread_ts=1792000000.000100&cid=C123",
	],
	["https://team.enterprise.slack.com/archives/C123/p1792000000000100", ""],
])("accepts the Slack permalink %s%s and cites it without parameters", async (link, parameters) => {
	const slack = { ...proposal, evidence: [{ source: "slack", url: link + parameters }] };
	const { check, publish } = setup(
		async ({ loadTools }) => {
			const tools = await loadTools();
			await tools[0]!.execute({});
			await tools.find((tool) => tool.name === "report_proposal")!.execute(slack);
			return { proposals: [slack], outcomes: [{ source: "slack", status: "complete" }] };
		},
		"slack",
		link,
	);
	const result = await check();
	expect(result.outcomes).toEqual([{ source: "slack", status: "complete" }]);
	expect(result.proposals.map(({ evidence }) => evidence[0]?.url)).toEqual([link]);
	expect(publish.mock.calls[0]?.[0].evidence[0].url).toBe(link);
});

it("drops only the malformed suggestion, keeps the source incomplete, and reports no private text", async () => {
	const malformed = {
		...proposal,
		title: "Private title",
		evidence: [{ source: "jira", url: "https://secret.example.com/browse/HIDDEN-1?token=abc" }],
	};
	const { check, reject } = setup(async ({ loadTools }) => {
		const tools = await loadTools();
		await tools[0]!.execute({});
		return { proposals: [malformed, proposal], outcomes };
	});
	await expect(check()).resolves.toEqual({
		proposals: [proposal],
		outcomes: [{ source: "jira", status: "failed" }],
	});
	expect(reject.mock.calls).toEqual([
		[{ reason: "malformed", links: ["https://x.x.com/browse/x?x=x"] }],
	]);
});
