import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { z } from "zod";
import type {
	DiscoveryIssue,
	DiscoveryMessage,
	DiscoveryRequest,
	DiscoverySource,
} from "../../contracts";
import { investigate } from "./investigate";
import type { DiscoveryGateway } from "./gateway";
import type { DiscoveryRunner } from "./runner";

const request: DiscoveryRequest = {
	id: randomUUID(),
	agentId: randomUUID(),
	instructions: "Find work",
	sources: [{ source: "jira", accountId: "jira-1", scopes: [] }],
	prior: [],
	workspaces: [{ id: "w-app", name: "Example App", folders: ["example-app"] }],
};
const issue = "https://work.atlassian.net/browse/TASK-12";
const proposal = {
	title: "Review the migration",
	why: "The blocker was removed",
	action: "Review and approve PR",
	workspaceId: null,
	score: 60,
	evidence: [{ source: "jira", url: issue }],
};
const outcomes = [{ source: "jira", status: "complete" }];

function setup(
	run: DiscoveryRunner,
	source: DiscoverySource = "jira",
	link: string | string[] = issue,
) {
	const execute = vi.fn(async () => "result");
	const preview = vi.fn<(url: string) => DiscoveryIssue | undefined>();
	const quote = vi.fn<(url: string) => Promise<DiscoveryMessage | undefined>>(
		async () => undefined,
	);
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
		hasEvidence: (url: string) => (Array.isArray(link) ? link.includes(url) : url === link),
		hasCrossLink: () => false,
		linkedIssue: () => undefined,
		issue: preview,
		quote,
		label: () => undefined,
		close: async () => {},
	}));
	const publish = vi.fn();
	const reject = vi.fn();
	const trace = vi.fn();
	return {
		trace,
		open,
		execute,
		preview,
		quote,
		publish,
		reject,
		check: (prior: DiscoveryRequest["prior"] = []) =>
			investigate(
				{ ...request, prior, sources: [{ source, accountId: "account-1", scopes: [] }] },
				{
					run,
					open,
					publish,
					reject,
					signal: new AbortController().signal,
					trace,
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
		id: "private",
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
			handled: privateCard.evidence,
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
				expect(JSON.parse(prompt())).toMatchObject({ prior: [], handled: [] });
				await tools[0]!.execute({});
				return { proposals: [], outcomes: [{ source: "slack", status: "complete" }] };
			},
		},
	);
	expect(refresh).toHaveBeenCalledWith("slack", scopes);
	expect(result.outcomes[0]?.status).toBe("complete");
});

it("tells the agent which links are handled, from connected sources only", async () => {
	const run = vi.fn<(prompt: string) => void>();
	const read = { source: "github" as const, url: pull };
	await together(
		{ github: pull },
		[],
		[],
		{},
		{ handled: [read, { source: "jira", url: issue }] },
		run,
	);
	expect(JSON.parse(run.mock.calls[0]![0]).handled).toEqual([pull]);
});

it("publishes only proposals backed by a successful read from this run", async () => {
	const { check, publish } = setup(async ({ loadTools, prompt }) => {
		const tools = await loadTools();
		expect(prompt()).not.toContain("private-token");
		const report = tools.find((tool) => tool.name === "report_proposals")!;
		await expect(report.execute({ proposals: [proposal] })).resolves.toContain(
			'"notPublished":[{"index":0',
		);
		expect(publish).not.toHaveBeenCalled();
		await tools.find((tool) => tool.name === "jira_read")!.execute({});
		await report.execute({ proposals: [proposal] });
		return { proposals: [proposal], outcomes };
	});
	await expect(check()).resolves.toMatchObject({ proposals: [proposal], outcomes });
	expect(publish.mock.calls).toEqual([[proposal]]);
});

it("publishes a batch once, naming what it refused, without needing it again in the result", async () => {
	const unread = { ...proposal, evidence: [{ source: "jira", url: `${issue}3` }] };
	const { check, publish } = setup(async ({ loadTools }) => {
		const tools = await loadTools();
		await tools[0]!.execute({});
		const report = tools.find((tool) => tool.name === "report_proposals")!;
		const answer = JSON.parse(await report.execute({ proposals: [unread, proposal] }));
		expect(answer).toMatchObject({ published: 1, notPublished: [{ index: 0 }] });
		const untitled = await report.execute({ proposals: [{ ...proposal, title: "" }] });
		expect(untitled).toMatch(/Malformed.*title/);
		const waiting = [{ what: "Reviews", count: 1, decision: "Private reasoning" }];
		await report.execute({ waiting, proposals: [{ ...proposal, title: "Corrected" }] });
		return { proposals: [], outcomes };
	});
	const { proposals } = await check();
	expect(proposals.map(({ title }) => title)).toEqual(["Corrected"]);
	expect(publish).toHaveBeenCalledTimes(2);
	expect(JSON.stringify([proposals, publish.mock.calls])).not.toContain("Private reasoning");
});

it("uses Jira's preview, never fields supplied by the agent, for progress and final results", async () => {
	const forged = {
		...proposal,
		evidence: [{ source: "jira", url: issue, issue: { summary: "Invented" } }],
	};
	const { check, preview, publish } = setup(async ({ loadTools }) => {
		const tools = await loadTools();
		await tools[0]!.execute({});
		await tools.find((tool) => tool.name === "report_proposals")!.execute({ proposals: [forged] });
		return { proposals: [forged], outcomes };
	});
	const details = { summary: "Review migration" };
	preview.mockReturnValue(details);
	const verified = { ...proposal, evidence: [{ source: "jira", url: issue, issue: details }] };
	await expect(check()).resolves.toMatchObject({ proposals: [verified] });
	expect(publish).toHaveBeenCalledWith(verified);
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
	const failed = {
		outcomes: [{ source: "jira", status: "failed" }],
		proposals: [],
		unchecked: [],
		finished: [],
	};
	await expect(quiet.check()).resolves.toEqual(failed);
	await expect(fabricated.check()).resolves.toEqual(failed);
});

it("refuses reads past the limit, even concurrent ones, but keeps what the agent found", async () => {
	const { check, execute, publish } = setup(async ({ loadTools }) => {
		const tools = await loadTools();
		const reads = await Promise.all(Array.from({ length: 30 }, () => tools[0]!.execute({})));
		expect(reads.filter((text) => /read limit reached/i.test(text))).toHaveLength(6);
		await tools
			.find((tool) => tool.name === "report_proposals")!
			.execute({ proposals: [proposal] });
		return { proposals: [proposal], outcomes };
	});
	await expect(check()).resolves.toEqual({
		proposals: [proposal],
		outcomes,
		unchecked: [],
		finished: [],
	});
	expect(execute).toHaveBeenCalledTimes(24);
	expect(publish).toHaveBeenCalledTimes(1);
});

it.each([undefined, "Review ".repeat(10)])(
	"keeps a verified suggestion whose action label is %j",
	async (action) => {
		const { check } = setup(async ({ loadTools }) => {
			const tools = await loadTools();
			await tools[0]!.execute({});
			return { proposals: [{ ...proposal, action }], outcomes };
		});
		await expect(check()).resolves.toEqual({
			proposals: [{ ...proposal, action: "Start session" }],
			outcomes,
			unchecked: [],
			finished: [],
		});
	},
);

it.each([
	["w-app", "w-app"],
	["w-invented", null],
])("offers the agent the workspaces and turns its choice of %s into %s", async (chosen, kept) => {
	const { check } = setup(async ({ loadTools, prompt }) => {
		const tools = await loadTools();
		expect(JSON.parse(prompt()).workspaces).toEqual(request.workspaces);
		await tools[0]!.execute({});
		return { proposals: [{ ...proposal, workspaceId: chosen }], outcomes };
	});
	await expect(check()).resolves.toMatchObject({ proposals: [{ workspaceId: kept }], outcomes });
});

it("does not spend the read limit on publishing suggestions", async () => {
	const { check, execute } = setup(async ({ loadTools }) => {
		const tools = await loadTools();
		const report = tools.find((tool) => tool.name === "report_proposals")!;
		await tools[0]!.execute({});
		for (let i = 0; i < 10; i++) await report.execute({ proposals: [proposal] });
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
			await tools.find((tool) => tool.name === "report_proposals")!.execute({ proposals: [slack] });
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

it("attaches each verified Slack quote to its own link, never one the agent wrote", async () => {
	const url = "https://team.slack.com/archives/C123/p1792000000000100";
	const message = {
		url,
		conversation: "team",
		direct: false,
		author: "Ada",
		text: "Please review",
	};
	const reply = { ...message, url: url.replace("0100", "0300"), author: "Bo", text: "Approved" };
	const missing = url.replace("0100", "0200");
	const slack = {
		...proposal,
		why: "",
		evidence: [url, missing, reply.url].map((url) => ({
			source: "slack",
			url,
			message: { ...message, text: "Invented" },
		})),
		message: { ...message, text: "Invented" },
	};
	const { check, publish, quote } = setup(
		async ({ loadTools }) => {
			const tools = await loadTools();
			await tools[0]!.execute({});
			await tools.find((tool) => tool.name === "report_proposals")!.execute({ proposals: [slack] });
			return { proposals: [slack], outcomes: [{ source: "slack", status: "complete" }] };
		},
		"slack",
		[url, missing, reply.url],
	);
	quote.mockImplementation(async (link) => {
		if (link === missing) throw new Error("Unavailable");
		return link === url ? message : reply;
	});
	const { proposals } = await check();
	const evidence = [
		{ source: "slack", url, message },
		{ source: "slack", url: missing },
		{ source: "slack", url: reply.url, message: reply },
	];
	expect(publish.mock.calls[0]?.[0].evidence).toEqual(evidence);
	expect(proposals.map((item) => item.evidence)).toEqual([evidence]);
	expect(JSON.stringify(proposals)).not.toContain("Invented");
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
		unchecked: [],
		finished: [],
	});
	expect(reject.mock.calls).toEqual([
		[{ reason: "malformed", links: ["https://x.x.com/browse/x?x=x"] }],
	]);
});

it("separates prior tasks the run reread and left out from ones it never read again", async () => {
	const task = (...urls: string[]) => ({
		...proposal,
		id: urls.join(" "),
		evidence: urls.map((url) => ({ source: "jira" as const, url })),
	});
	const [unread, other] = [issue.replace("12", "13"), issue.replace("12", "14")];
	const { check } = setup(async ({ loadTools }) => {
		const tools = await loadTools();
		await tools[0]!.execute({});
		const report = tools.find((tool) => tool.name === "report_proposals")!;
		await expect(report.execute({ proposals: [task(issue, unread)] })).resolves.toContain(
			'"notPublished":[{"index":0',
		);
		return { proposals: [], outcomes };
	});
	const resolved = setup(async ({ loadTools }) => {
		await (await loadTools())[0]!.execute({});
		return { proposals: [], outcomes };
	});
	await expect(resolved.check([task(issue)])).resolves.toMatchObject({ outcomes, unchecked: [] });
	await expect(check([task(other)])).resolves.toMatchObject({ outcomes, unchecked: [other] });
	await expect(check([task(issue, unread)])).resolves.toMatchObject({
		outcomes,
		unchecked: [issue, unread],
	});
});

it("believes the agent that a prior task is finished only if this run reread it", async () => {
	const task = (id: string, url: string) => ({
		...proposal,
		id,
		evidence: [{ source: "jira" as const, url }],
	});
	const { check } = setup(async ({ loadTools, prompt }) => {
		await (await loadTools())[0]!.execute({});
		expect(JSON.parse(prompt()).prior).toMatchObject([{ id: "read" }, { id: "unread" }]);
		const finished = [
			{ id: "read", reason: "Fixed by pull request #12" },
			{ id: "unread", reason: "Guessed" },
			{ id: "invented", reason: "Never saved" },
			"malformed",
		];
		return { proposals: [], outcomes, finished };
	});
	const unread = `${issue}3`;
	await expect(check([task("read", issue), task("unread", unread)])).resolves.toMatchObject({
		finished: [{ id: "read", reason: "Fixed by pull request #12" }],
		unchecked: [unread],
	});
});

it("reports why a read failed without hiding the failure from the agent", async () => {
	const { check, execute, trace } = setup(async ({ loadTools }) => {
		await expect((await loadTools())[0]!.execute({})).rejects.toThrow("Discovery read failed");
		return { proposals: [], outcomes };
	});
	execute.mockRejectedValueOnce(new Error("Discovery read failed"));
	await check();
	expect(trace).toHaveBeenLastCalledWith(expect.any(String), "Discovery read failed");
});

it("tells the person when failed requests left a source incomplete, but not once the agent made up for them", async () => {
	const checked = async (status: string) => {
		const { check, execute } = setup(async ({ loadTools }) => {
			const [read] = await loadTools();
			await read!.execute({}).catch(() => {});
			await read!.execute({});
			return { proposals: [], finished: [], outcomes: [{ source: "jira", status }] };
		});
		execute.mockRejectedValueOnce(new Error("Discovery read failed"));
		return (await check()).outcomes;
	};
	expect(await checked("failed")).toEqual([
		{
			source: "jira",
			status: "failed",
			message: "Some Jira requests failed, so results may be incomplete. Try again.",
		},
	]);
	expect(await checked("complete")).toEqual([{ source: "jira", status: "complete" }]);
});

const thread = "https://team.slack.com/archives/C123/p1792000000000100";
const pull = "https://github.com/acme/app/pull/12";

/** Connects several sources at once; `links` are the mentions their items really contain. */
function together(
	urls: Partial<Record<DiscoverySource, string>>,
	links: [string, string][],
	cited: DiscoverySource[],
	github: Partial<DiscoveryGateway> = {},
	extra: {
		linkedGithubUrl?: string;
		prior?: DiscoveryRequest["prior"];
		handled?: DiscoveryRequest["handled"];
	} = {},
	onPrompt: (prompt: string) => void = () => {},
) {
	const sources = Object.keys(urls) as DiscoverySource[];
	const mentions = (from: string, to: string) => links.some(([a, b]) => a === from && b === to);
	return investigate(
		{
			...request,
			prior: extra.prior ?? [],
			handled: extra.handled,
			sources: sources.map((source) => ({ source, accountId: "account-1", scopes: [] })),
		},
		{
			signal: new AbortController().signal,
			trace: vi.fn(),
			publish: vi.fn(),
			reject: vi.fn(),
			refresh: vi.fn(),
			grant: async () => ({ accountId: "account-1", label: "Account", scopes: [] }),
			open: async (source) => ({
				tools: [],
				close: async () => {},
				checked: () => true,
				revoked: () => false,
				label: () => undefined,
				hasEvidence: (url) => url === urls[source],
				hasCrossLink: mentions,
				linkedGithubItem: (url) => (mentions(url, pull) ? pull : undefined),
				...(source === "slack" && {
					tools: [{ name: "read", description: "", inputSchema: {}, execute: async () => "" }],
				}),
				...(source === "github" && {
					tools: [{ name: "list", description: "", inputSchema: {}, execute: async () => "" }],
					...github,
				}),
			}),
			async run({ loadTools, prompt }) {
				await loadTools();
				onPrompt(prompt());
				const evidence = cited.map((source) => ({
					source,
					url: urls[source],
					...(source === "slack" && { linkedGithubUrl: extra.linkedGithubUrl }),
				}));
				return {
					proposals: evidence.length ? [{ ...proposal, evidence }] : [],
					outcomes: sources.map((source) => ({ source, status: "complete" })),
				};
			},
		},
	);
}

it("lets one task cite anything this run read, in any source", async () => {
	const urls = { slack: thread, jira: issue, github: pull };
	const { proposals } = await together(urls, [], ["slack", "jira", "github"]);
	expect(proposals[0]?.evidence.map(({ url }) => url)).toEqual([thread, issue, pull]);
});

it("records the pull request a message links even when the agent leaves it out", async () => {
	const urls = { slack: thread, github: pull };
	const { proposals } = await together(urls, [[thread, pull]], ["slack"]);
	expect(proposals[0]?.evidence).toMatchObject([{ url: thread, linkedGithubUrl: pull }]);
});

it("attaches GitHub's own preview and reports a partial answer as an incomplete check", async () => {
	const item = {
		kind: "pull-request" as const,
		repository: "acme/app",
		number: 12,
		title: "Add export",
		state: "open" as const,
	};
	const message = "An organization requires single sign-on.";
	const result = await together({ github: pull }, [], ["github"], {
		githubItem: () => item,
		problem: () => message,
	});
	expect(result.proposals).toMatchObject([{ evidence: [{ url: pull, item }] }]);
	expect(result.outcomes).toEqual([{ source: "github", status: "failed", message }]);
});

it("tells the agent what the person already merged, when GitHub is connected", async () => {
	const seen: unknown[] = [];
	const note = (prompt: string) => seen.push(JSON.parse(prompt).recentlyMerged);
	const merged = JSON.stringify({ total: 1, items: [{ url: pull }] });
	await together(
		{ slack: thread, github: pull },
		[],
		[],
		{ recentlyMerged: () => merged },
		{},
		note,
	);
	await together({ slack: thread }, [], [], {}, {}, note);
	expect(seen).toEqual([merged, undefined]);
});

it("keeps a match the agent made itself, without recording it as a link in the message", async () => {
	const urls = { slack: thread, github: pull };
	const claim = { linkedGithubUrl: pull };
	const { proposals } = await together(urls, [], ["slack", "github"], {}, claim);
	expect(proposals[0]?.evidence[0]).toMatchObject({ url: thread, linkedGithubUrl: undefined });
});

it("does not count a task as reread when only the message behind it was", async () => {
	const missed = `${pull}3`;
	const task = (url: string) => ({
		...proposal,
		id: url,
		evidence: [
			{ source: "slack" as const, url: thread },
			{ source: "github" as const, url },
		],
	});
	const prior = [task(pull), task(missed)];
	const { unchecked } = await together({ slack: thread, github: pull }, [], [], {}, { prior });
	expect(unchecked).toEqual([thread, missed]);
});
