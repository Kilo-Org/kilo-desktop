import { afterEach, expect, it, vi } from "vitest";
import {
	definePlugin,
	KernelIdentityProvider,
	type DomainObjectMethodImpls,
} from "@kilo-desktop/kernel";
import { createMainKernel, type MainKernel } from "@kilo-desktop/kernel/main";
import { createMemoryStorage, createTestHost } from "@kilo-desktop/kernel/testing";
import {
	CORE_DEFINITIONS,
	Discovery,
	type DiscoveryProposal,
} from "@kilo-desktop/plugin-core/contracts";
import core from "@kilo-desktop/plugin-core/plugin.json";
import manifest from "../../plugin.json";
import { HOME_DEFINITIONS, Tasks } from "../contracts";
import { homeMainEntry } from "./index";

const link = "https://team.atlassian.net/browse/APP-12";
const handoff: DiscoveryProposal = {
	title: "Draft the release handoff",
	why: "Support needs the final migration steps.",
	score: 70,
	evidence: [
		{
			source: "slack",
			url: "https://team.slack.com/archives/C12/p1234567890123456",
			linkedJiraUrl: link,
		},
	],
};
const issue: DiscoveryProposal = {
	...handoff,
	score: 95,
	evidence: [{ source: "jira", url: link }],
};
let kernel: MainKernel;
function deferred() {
	let resolve!: () => void;
	const promise = new Promise<void>((done) => {
		resolve = done;
	});
	return { promise, resolve };
}
afterEach(async () => {
	vi.useRealTimers();
	await kernel?.stop();
});

async function boot(
	run: DomainObjectMethodImpls<typeof Discovery>["run"],
	storage = createMemoryStorage("/home"),
) {
	let org = "team";
	let notify = () => {};
	kernel = createMainKernel({
		host: createTestHost({ flagOverrides: { "proactive-home": true } }),
		hostServices: () => ({ storage }),
		registrations: [
			{
				manifest: core,
				definitions: CORE_DEFINITIONS,
				entry: definePlugin({
					register(sdk) {
						sdk.extensions.implement(KernelIdentityProvider, "kilo-account", {
							current: () => ({ id: "person", organization: { id: org } }),
							subscribe(fn) {
								notify = fn;
								return () => {};
							},
						});
						sdk.domainObjects.provide(Discovery, () => ({
							initialState: {},
							methods: {
								connect: ({ source }) => ({
									accountId: `${source}-account`,
									label: "Team",
									scopes: [],
								}),
								disconnect: () => {},
								cancel: () => {},
								run,
							},
						}));
					},
				}),
			},
			{ manifest, definitions: HOME_DEFINITIONS, entry: homeMainEntry },
		],
	});
	await kernel.start();
	const tasks = kernel.kernelSdk.domainObjects.get(Tasks)!;
	return {
		tasks,
		storage,
		changeOrg(next: string) {
			org = next;
			notify();
		},
	};
}

it("automatically checks on approval, restores without rerunning, and enriches an explicit cross-link under the same identity", async () => {
	const run = vi.fn<DomainObjectMethodImpls<typeof Discovery>["run"]>(({ sources }) => ({
		proposals: sources.length === 1 ? [handoff] : [issue],
		outcomes: sources.map(({ source }) => ({ source, status: "complete" })),
	}));
	const first = await boot(run);
	await first.tasks.methods.connect({ source: "slack" });
	await vi.waitFor(() => expect(first.tasks.getState().runs[0]?.finishedAt).toBeDefined());
	const saved = first.tasks.getState();
	expect(saved.cards).toMatchObject([handoff]);
	await kernel.stop();
	const { tasks } = await boot(run, first.storage);
	expect(tasks.getState()).toEqual(saved);
	expect(run).toHaveBeenCalledTimes(1);
	await tasks.methods.connect({ source: "jira" });
	await vi.waitFor(() => expect(tasks.getState().cards[0]?.evidence).toHaveLength(2));
	expect(run.mock.calls[1]![0]).toMatchObject({
		agentId: saved.runs[0]!.agentId,
		prior: [handoff],
	});
	expect(run.mock.calls[1]![0].id).not.toBe(saved.runs[0]!.id);
	await tasks.methods.refresh({});
	expect(tasks.getState().cards).toMatchObject([{ id: saved.cards[0]!.id, score: 95 }]);
});

it("does not reuse week-old suggestions or history when Desktop stays open", async () => {
	vi.useFakeTimers({ toFake: ["Date"] });
	const run = vi
		.fn<DomainObjectMethodImpls<typeof Discovery>["run"]>()
		.mockResolvedValueOnce({
			proposals: [issue],
			outcomes: [{ source: "jira", status: "complete" }],
		})
		.mockRejectedValueOnce(new Error("offline"));
	const { tasks } = await boot(run);
	await tasks.methods.connect({ source: "jira" });
	vi.setSystemTime(Date.now() + 8 * 86400000);
	await tasks.methods.refresh({});
	expect(run.mock.calls[1]![0].prior).toEqual([]);
	expect(tasks.getState().cards).toEqual([]);
	expect(tasks.getState().runs).toHaveLength(1);
});

it("coalesces duplicate triggers and drops a cancelled check even when another grant arrived", async () => {
	const done = deferred();
	const run = vi.fn<DomainObjectMethodImpls<typeof Discovery>["run"]>(async () => {
		await done.promise;
		return { proposals: [handoff], outcomes: [{ source: "slack", status: "complete" }] };
	});
	const { tasks } = await boot(run);
	const first = tasks.methods.connect({ source: "slack" });
	await vi.waitFor(() => expect(run).toHaveBeenCalledOnce());
	await tasks.methods.refresh({});
	await tasks.methods.connect({ source: "jira" });
	await tasks.methods.cancel({});
	done.resolve();
	await first;
	expect(run).toHaveBeenCalledOnce();
	expect(tasks.getState().cards).toEqual([]);
	expect(tasks.getState().sources.map((item) => item.status)).toEqual(["failed", "failed"]);
});

it("isolates organizations and does not publish late replies from the previous organization", async () => {
	const done = deferred();
	const { tasks, changeOrg } = await boot(async () => {
		await done.promise;
		return { proposals: [issue], outcomes: [{ source: "jira", status: "complete" }] };
	});
	const first = tasks.methods.connect({ source: "jira" });
	await vi.waitFor(() => expect(tasks.getState().runs).toHaveLength(1));
	changeOrg("other");
	done.resolve();
	await first;
	expect(tasks.getState()).toMatchObject({
		cards: [],
		runs: [],
		sources: [{ status: "disconnected" }, { status: "disconnected" }],
	});
	changeOrg("team");
	expect(tasks.getState().runs[0]?.outcomes).toEqual([{ source: "jira", status: "failed" }]);
});

it("keeps failed-source results stale, replaces resolved work on successful checks and clears history separately from grants", async () => {
	const run = vi
		.fn<DomainObjectMethodImpls<typeof Discovery>["run"]>()
		.mockResolvedValueOnce({
			proposals: [issue],
			outcomes: [{ source: "jira", status: "complete" }],
		})
		.mockRejectedValueOnce(new Error("offline"))
		.mockResolvedValueOnce({ proposals: [], outcomes: [{ source: "jira", status: "complete" }] });
	const { tasks } = await boot(run);
	await tasks.methods.connect({ source: "jira" });
	await tasks.methods.refresh({});
	expect(tasks.getState().cards).toMatchObject([issue]);
	expect(tasks.getState().sources[1]?.status).toBe("failed");
	await tasks.methods.refresh({});
	expect(tasks.getState().cards).toEqual([]);
	expect(tasks.getState().sources[1]?.status).toBe("complete");
	await tasks.methods.clear({});
	expect(tasks.getState().runs).toEqual([]);
	expect(tasks.getState().sources[1]?.accountId).toBeDefined();
	await tasks.methods.disconnect({ source: "jira" });
	expect(tasks.getState().sources[1]?.accountId).toBeUndefined();
});

it("keeps a newly verified Jira result even when an earlier linked Slack grant expires", async () => {
	const run = vi
		.fn<DomainObjectMethodImpls<typeof Discovery>["run"]>()
		.mockResolvedValueOnce({
			proposals: [handoff],
			outcomes: [{ source: "slack", status: "complete" }],
		})
		.mockResolvedValueOnce({
			proposals: [issue],
			outcomes: [
				{ source: "slack", status: "reconnect" },
				{ source: "jira", status: "complete" },
			],
		});
	const { tasks } = await boot(run);
	await tasks.methods.connect({ source: "slack" });
	await tasks.methods.connect({ source: "jira" });
	expect(tasks.getState().cards).toMatchObject([issue]);
	expect(tasks.getState().sources[0]?.status).toBe("reconnect");
});
