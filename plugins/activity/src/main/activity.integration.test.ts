import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import {
	definePlugin,
	KernelIdentityProvider,
	type DomainObjectMethodImpls,
	type DomainObjectProvider,
} from "@kilo-desktop/kernel";
import { createMainKernel, type MainKernel } from "@kilo-desktop/kernel/main";
import { createMemoryStorage, createTestHost } from "@kilo-desktop/kernel/testing";
import {
	CORE_DEFINITIONS,
	Discovery,
	type DiscoveryProposal,
	type DiscoverySuggestion,
	Models,
} from "@kilo-desktop/plugin-core/contracts";
import core from "@kilo-desktop/plugin-core/plugin.json";
import {
	WORK_SESSIONS_DEFINITIONS,
	type WorkSession,
	WorkSessions,
	Workspaces,
	type Workspace,
} from "@kilo-desktop/plugin-work-sessions/contracts";
import workSessions from "@kilo-desktop/plugin-work-sessions/plugin.json";
import manifest from "../../plugin.json";
import { ACTIVITY_DEFINITIONS, type ActivityState, Tasks } from "../contracts";
import { activityMainEntry } from "./index";

const link = "https://team.atlassian.net/browse/APP-12";
const handoff: DiscoveryProposal = {
	title: "Draft the release handoff",
	why: "Support needs the final migration steps.",
	action: "Draft handoff",
	workspaceId: null,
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
const project = (id: string, name: string, path: string): Workspace => ({
	id,
	name,
	folders: [{ id: `f-${id}`, path, isPrimary: true, position: 0 }],
	createdAt: 1,
	updatedAt: 1,
});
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
	storage = createMemoryStorage("/activity"),
	{
		modelsReady = true,
		signedIn = true,
		sessions = [],
	}: { modelsReady?: boolean; signedIn?: boolean; sessions?: WorkSession[] } = {},
) {
	let models!: DomainObjectProvider<typeof Models>;
	let workSessionsObject!: DomainObjectProvider<typeof WorkSessions>;
	const setArchived = (id: string, archived: boolean) => {
		const before = workSessionsObject.state.workSessions.find((item) => item.id === id)!;
		const after = { ...before, archived };
		workSessionsObject.setState({
			workSessions: workSessionsObject.state.workSessions.map((item) =>
				item.id === id ? after : item,
			),
		});
		workSessionsObject.emit("updated", { before, after });
		return after;
	};
	const removeSession = vi.fn(
		({ id }: { id: string; removeCopy?: boolean; keepCopy?: boolean }) => {
			const workSession = workSessionsObject.state.workSessions.find((item) => item.id === id)!;
			workSessionsObject.setState({
				workSessions: workSessionsObject.state.workSessions.filter((item) => item.id !== id),
			});
			workSessionsObject.emit("deleted", { workSession } as never);
			return { deleted: true } as { deleted: boolean; copyError?: string };
		},
	);
	let org: string | null = signedIn ? "team" : null;
	let notify = () => {};
	kernel = createMainKernel({
		host: createTestHost({ flagOverrides: { activity: true } }),
		hostServices: () => ({ storage }),
		registrations: [
			{
				manifest: core,
				definitions: CORE_DEFINITIONS,
				entry: definePlugin({
					register(sdk) {
						sdk.extensions.implement(KernelIdentityProvider, "kilo-account", {
							current: () => (org ? { id: "person", organization: { id: org } } : null),
							subscribe(fn) {
								notify = fn;
								return () => {};
							},
						});
						models = sdk.domainObjects.provide(Models, () => ({
							initialState: {
								ready: modelsReady,
								followingAccount: false,
								aiProviders: {},
								models: {},
								defaults: {},
								preferences: {
									byAgent: {},
									variants: {},
									recent: [],
									favorites: [],
									autoFreeModels: true,
								},
								gatewayCatalog: { details: [], fetchedAt: null },
							},
							methods: new Proxy({}, { get: () => () => undefined }) as never,
						}));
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
			{
				manifest: workSessions,
				definitions: WORK_SESSIONS_DEFINITIONS,
				entry: definePlugin({
					register(sdk) {
						workSessionsObject = sdk.domainObjects.provide(WorkSessions, () => ({
							initialState: { workSessions: sessions },
							methods: new Proxy(
								{},
								{
									get: (_, name) =>
										name === "setArchived"
											? ({ id, archived }: { id: string; archived: boolean }) =>
													setArchived(id, archived)
											: name === "remove"
												? removeSession
												: () => undefined,
								},
							) as never,
						}));
						sdk.domainObjects.provide(Workspaces, () => ({
							initialState: {
								workspaces: [
									project("w-app", "Example App", "/Users/person/code/example-app"),
									project("w-site", "Website", "/Users/person/code/site"),
								],
								activeId: "w-site",
								unavailableFolderIds: [],
							},
							methods: new Proxy({}, { get: () => () => undefined }) as never,
						}));
					},
				}),
			},
			{ manifest, definitions: ACTIVITY_DEFINITIONS, entry: activityMainEntry },
		],
	});
	await kernel.start();
	const tasks = kernel.kernelSdk.domainObjects.get(Tasks)!;
	return {
		tasks,
		storage,
		loadModels: () => models.setState({ ...models.state, ready: true }),
		sessions: () => workSessionsObject.state.workSessions,
		archiveSession: (id: string) => setArchived(id, true),
		removeSession,
		deleteSession: (id: string) => removeSession({ id }),
		changeOrg(next: string) {
			org = next;
			notify();
		},
	};
}

it("moves the existing queue to Activity without replacing a newer checkpoint", async () => {
	const root = await mkdtemp(path.join(tmpdir(), "kilo-activity-"));
	onTestFinished(() => rm(root, { recursive: true, force: true }));
	const legacy = path.join(root, "kilo.home");
	const current = path.join(root, manifest.id);
	const storage = createMemoryStorage(current);
	const run = vi.fn<DomainObjectMethodImpls<typeof Discovery>["run"]>();
	const first = await boot(run, storage);
	await first.tasks.methods.clear({});
	await kernel.stop();
	const [namespace, checkpoint] = [...storage.saved.entries()][0]!;
	const filename = `${namespace}.json`;
	const saved = JSON.stringify(checkpoint);
	await mkdir(legacy);
	await writeFile(path.join(legacy, filename), saved);
	await boot(run, storage);
	expect(await readFile(path.join(current, filename), "utf8")).toBe(saved);
	await expect(readFile(path.join(legacy, filename))).rejects.toMatchObject({ code: "ENOENT" });
	await kernel.stop();
	await writeFile(path.join(legacy, filename), "older");
	await boot(run, storage);
	expect(await readFile(path.join(current, filename), "utf8")).toBe(saved);
});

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
	expect(tasks.getState().sources.map((item) => item.status)).toEqual([
		"failed",
		"failed",
		"disconnected",
	]);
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
		sources: ["slack", "jira", "github"].map((source) => ({ source, status: "disconnected" })),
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

it("offers workspaces by name without their paths and keeps the person's choice over later guesses", async () => {
	const run = vi.fn<DomainObjectMethodImpls<typeof Discovery>["run"]>(() => ({
		proposals: [{ ...issue, workspaceId: "w-app" }],
		outcomes: [{ source: "jira", status: "complete" }],
	}));
	const { tasks } = await boot(run);
	await tasks.methods.connect({ source: "jira" });
	expect(run.mock.calls[0]![0].workspaces).toEqual([
		{ id: "w-app", name: "Example App", folders: ["example-app"] },
		{ id: "w-site", name: "Website", folders: ["site"] },
	]);
	const [card] = tasks.getState().cards;
	expect(card).toMatchObject({ workspaceId: "w-app" });
	await tasks.methods.setWorkspace({ id: card!.id, workspaceId: null });
	await tasks.methods.refresh({});
	expect(run.mock.calls[1]![0].prior).toMatchObject([{ workspaceId: null }]);
	expect(tasks.getState().cards).toMatchObject([{ id: card!.id, workspaceId: null }]);
});

it("keeps the Jira preview through a link-only refresh without sending it back as prior work", async () => {
	const preview = { summary: "Migration checklist", status: "In progress" };
	const evidence = [{ source: "jira" as const, url: link, issue: preview }];
	const outcomes = [{ source: "jira" as const, status: "complete" as const }];
	const run = vi
		.fn<DomainObjectMethodImpls<typeof Discovery>["run"]>()
		.mockResolvedValueOnce({ proposals: [{ ...issue, evidence }], outcomes })
		.mockResolvedValueOnce({ proposals: [issue], outcomes });
	const { tasks } = await boot(run);
	await tasks.methods.connect({ source: "jira" });
	await tasks.methods.refresh({});
	expect(run.mock.calls[1]![0].prior[0]?.evidence).toEqual(issue.evidence);
	expect(tasks.getState().cards[0]?.evidence).toEqual(evidence);
});

it("keeps Slack quotes per URL across refreshes without feeding them back to discovery", async () => {
	const url = "https://team.slack.com/archives/C123/p1792000000000100";
	const message = {
		url,
		conversation: "team",
		direct: false,
		author: "Ada",
		text: "Please review",
	};
	const reply = {
		...message,
		url: url.replace("0100", "0200"),
		author: "Bo",
		text: "Approved",
		avatar: "data:image/png;base64,aW1n",
	};
	const evidence = [message, reply].map((message) => ({
		source: "slack" as const,
		url: message.url,
		message,
	}));
	const links = evidence.map(({ source, url }) => ({ source, url }));
	const slack = { ...issue, why: "", evidence: links };
	const run = vi
		.fn<DomainObjectMethodImpls<typeof Discovery>["run"]>()
		.mockResolvedValueOnce({
			proposals: [{ ...slack, evidence }],
			outcomes: [{ source: "slack", status: "complete" }],
		})
		.mockResolvedValueOnce({
			proposals: [
				{
					...slack,
					evidence: [
						links[0]!,
						{ ...links[1]!, message: { ...reply, avatar: undefined, text: "Updated" } },
					],
				},
			],
			outcomes: [{ source: "slack", status: "complete" }],
		})
		.mockResolvedValueOnce({ proposals: [], outcomes: [{ source: "slack", status: "reconnect" }] });
	const first = await boot(run);
	await first.tasks.methods.connect({ source: "slack" });
	await kernel.stop();
	const { tasks } = await boot(run, first.storage);
	expect(tasks.getState().cards[0]?.evidence).toEqual(evidence);
	await tasks.methods.refresh({});
	expect(run.mock.calls[1]![0].prior[0]?.evidence).toEqual(links);
	expect(tasks.getState().cards[0]?.evidence).toMatchObject([
		{ message },
		{ message: { ...reply, text: "Updated" } },
	]);
	await tasks.methods.snooze({ id: tasks.getState().cards[0]!.id, until: null });
	await tasks.methods.refresh({});
	expect(tasks.getState().cards[0]?.evidence).toEqual(links);
});

it("restores an older card's single Slack quote on its matching citation", async () => {
	const first = await boot(found);
	await first.tasks.methods.connect({ source: "jira" });
	await kernel.stop();
	const [namespace, saved] = [...first.storage.saved.entries()][0]!;
	const { state } = saved as { state: ActivityState };
	const url = handoff.evidence[0]!.url;
	const message = {
		url,
		author: "Ada",
		text: "Please review",
		direct: false,
		conversation: "team",
	};
	const card = { ...state.cards[0]!, message, evidence: [...issue.evidence, ...handoff.evidence] };
	first.storage.saved.set(namespace, { ...saved, state: { ...state, cards: [card] } });
	const { tasks } = await boot(found, first.storage);
	expect(tasks.getState().cards[0]?.evidence).toEqual([
		{ ...handoff.evidence[0], message },
		...issue.evidence,
	]);
});

it("keeps a saved task that a complete check never reread, and drops one it reread and left out", async () => {
	const other = { ...issue, evidence: [{ source: "jira" as const, url: `${link}3` }] };
	const complete = [{ source: "jira" as const, status: "complete" as const }];
	const run = vi
		.fn<DomainObjectMethodImpls<typeof Discovery>["run"]>()
		.mockResolvedValueOnce({ proposals: [issue, other], outcomes: complete })
		.mockResolvedValueOnce({ proposals: [], outcomes: complete, unchecked: [link] });
	const { tasks } = await boot(run);
	await tasks.methods.connect({ source: "jira" });
	expect(tasks.getState().cards).toHaveLength(2);
	await tasks.methods.refresh({});
	expect(tasks.getState().cards).toMatchObject([{ evidence: [{ url: link }] }]);
	expect(tasks.getState().sources[1]?.status).toBe("complete");
});

it("moves a task a check finds finished to Done, and leaves it alone once the person reopens it", async () => {
	const run = vi.fn<DomainObjectMethodImpls<typeof Discovery>["run"]>(({ prior }) => ({
		proposals: prior.length ? [] : [issue],
		outcomes: [{ source: "jira", status: "complete" }],
		finished: prior.map(({ id }) => ({ id, reason: "Fixed by pull request #12" })),
	}));
	const first = await boot(run);
	await first.tasks.methods.connect({ source: "jira" });
	const { id } = first.tasks.getState().cards[0]!;
	await first.tasks.methods.refresh({});
	const done = { id, title: issue.title, finished: "Fixed by pull request #12" };
	expect(first.tasks.getState().cards).toMatchObject([{ ...done, archivedAt: expect.any(Number) }]);
	await kernel.stop();
	const { tasks } = await boot(run, first.storage);
	expect(tasks.getState().cards).toMatchObject([done]);
	await tasks.methods.setArchived({ id, archived: false });
	await tasks.methods.refresh({});
	expect(run.mock.lastCall![0]).toMatchObject({ prior: [], handled: issue.evidence });
	const [reopened, ...others] = tasks.getState().cards;
	expect(others).toEqual([]);
	expect(reopened).toMatchObject({ id });
	expect(reopened?.archivedAt).toBeUndefined();
	expect(reopened?.finished).toBeUndefined();
});

it("keeps a finished task open while part of it is suggested again or a source it cites failed", async () => {
	const finish = ({ prior }: { prior: { id: string }[] }) =>
		prior.map(({ id }) => ({ id, reason: "Merged" }));
	const failed = [outcomes[0]!, { source: "github" as const, status: "failed" as const }];
	const run = vi
		.fn<DomainObjectMethodImpls<typeof Discovery>["run"]>()
		.mockResolvedValueOnce({ proposals: [task("Fix", asked, pull(1))], outcomes })
		.mockImplementationOnce((input) => ({
			proposals: [],
			outcomes: failed,
			finished: finish(input),
		}))
		.mockImplementationOnce((input) => ({
			proposals: [task("Release the fix", asked, pull(1))],
			outcomes,
			finished: finish(input),
		}));
	const { tasks } = await boot(run);
	await tasks.methods.connect({ source: "slack" });
	const { id } = tasks.getState().cards[0]!;
	for (const title of ["Fix", "Release the fix"]) {
		await tasks.methods.refresh({});
		expect(tasks.getState().cards).toMatchObject([{ id, title }]);
		expect(tasks.getState().cards[0]?.archivedAt).toBeUndefined();
	}
});

it("offers GitHub to a queue saved before it was a source, and keeps the sources already connected", async () => {
	const run = vi.fn<DomainObjectMethodImpls<typeof Discovery>["run"]>(() => ({
		proposals: [],
		outcomes: [{ source: "jira", status: "complete" }],
	}));
	const first = await boot(run);
	await first.tasks.methods.connect({ source: "jira" });
	await kernel.stop();
	const [namespace, saved] = [...first.storage.saved.entries()][0]!;
	const { state } = saved as { state: ActivityState };
	const sources = state.sources.filter(({ source }) => source !== "github");
	first.storage.saved.set(namespace, { ...saved, state: { ...state, sources } });
	const { tasks } = await boot(run, first.storage);
	expect(tasks.getState().sources).toMatchObject([
		{ source: "slack", status: "disconnected" },
		{ source: "jira", status: "complete", accountId: "jira-account" },
		{ source: "github", status: "disconnected" },
	]);
});

it("joins a Slack request with the pull request it links to, and says why GitHub is incomplete", async () => {
	const url = "https://github.com/acme/app/pull/12";
	const item = {
		kind: "pull-request" as const,
		repository: "acme/app",
		number: 12,
		title: "Add export",
		state: "open" as const,
	};
	const asked: DiscoverySuggestion = {
		...handoff,
		evidence: [{ source: "slack", url: handoff.evidence[0]!.url, linkedGithubUrl: url }],
	};
	const review: DiscoverySuggestion = {
		...handoff,
		evidence: [{ source: "github", url, item }],
	};
	const message = "An organization requires single sign-on.";
	const run = vi
		.fn<DomainObjectMethodImpls<typeof Discovery>["run"]>()
		.mockResolvedValueOnce({
			proposals: [asked],
			outcomes: [{ source: "slack", status: "complete" }],
		})
		.mockResolvedValueOnce({
			proposals: [review],
			outcomes: [
				{ source: "slack", status: "complete" },
				{ source: "github", status: "failed", message },
			],
		})
		.mockResolvedValueOnce({
			proposals: [{ ...review, evidence: [{ source: "github", url }] }],
			outcomes: [
				{ source: "slack", status: "complete" },
				{ source: "github", status: "complete" },
			],
		});
	const { tasks } = await boot(run);
	await tasks.methods.connect({ source: "slack" });
	await tasks.methods.connect({ source: "github" });
	expect(tasks.getState().cards).toMatchObject([{ evidence: [asked.evidence[0]!, { url, item }] }]);
	expect(tasks.getState().sources[2]).toMatchObject({ status: "failed", message });
	await tasks.methods.refresh({});
	expect(tasks.getState().cards).toMatchObject([{ evidence: [{ source: "slack" }, { item }] }]);
	expect(tasks.getState().sources[2]).toMatchObject({ status: "complete", message: undefined });
});

const MINUTE = 60_000;
const quiet: DomainObjectMethodImpls<typeof Discovery>["run"] = ({ sources }) => ({
	proposals: [],
	outcomes: sources.map(({ source }) => ({ source, status: "complete" })),
});

it("checks on a schedule only after the person turns background checks on, and stops when they turn them off", async () => {
	vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
	const run = vi.fn(quiet);
	const { tasks } = await boot(run);
	await tasks.methods.connect({ source: "jira" });
	await vi.advanceTimersByTimeAsync(600 * MINUTE);
	expect(run).toHaveBeenCalledTimes(1);
	await tasks.methods.refresh({});
	await tasks.methods.setBackgroundChecks({ enabled: true });
	await vi.advanceTimersByTimeAsync(89 * MINUTE);
	expect(run).toHaveBeenCalledTimes(2);
	await vi.advanceTimersByTimeAsync(MINUTE);
	expect(run).toHaveBeenCalledTimes(3);
	await vi.advanceTimersByTimeAsync(90 * MINUTE);
	expect(run).toHaveBeenCalledTimes(4);
	await tasks.methods.setBackgroundChecks({ enabled: false });
	await vi.advanceTimersByTimeAsync(600 * MINUTE);
	expect(run).toHaveBeenCalledTimes(4);
});

it("keeps the schedule when the person checks again in between", async () => {
	vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
	const run = vi.fn(quiet);
	const { tasks } = await boot(run);
	await tasks.methods.connect({ source: "jira" });
	await tasks.methods.setBackgroundChecks({ enabled: true });
	const { nextCheckAt } = tasks.getState().background;
	await vi.advanceTimersByTimeAsync(60 * MINUTE);
	await tasks.methods.refresh({});
	expect(tasks.getState().background.nextCheckAt).toBe(nextCheckAt);
	await vi.advanceTimersByTimeAsync(30 * MINUTE);
	expect(run).toHaveBeenCalledTimes(3);
});

it("skips a scheduled check while another is still running", async () => {
	vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
	const done = deferred();
	const run = vi.fn(quiet);
	const { tasks } = await boot(run);
	await tasks.methods.connect({ source: "jira" });
	await tasks.methods.setBackgroundChecks({ enabled: true });
	await vi.advanceTimersByTimeAsync(89 * MINUTE);
	run.mockImplementationOnce(async (input, caller) => {
		await done.promise;
		return quiet(input, caller);
	});
	const manual = tasks.methods.refresh({});
	await vi.advanceTimersByTimeAsync(MINUTE);
	done.resolve();
	await manual;
	await vi.advanceTimersByTimeAsync(89 * MINUTE);
	expect(run).toHaveBeenCalledTimes(2);
	await vi.advanceTimersByTimeAsync(MINUTE);
	expect(run).toHaveBeenCalledTimes(3);
});

it("catches up once after sleep and waits for the network", async () => {
	vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
	const run = vi.fn(quiet);
	const { tasks } = await boot(run);
	await tasks.methods.connect({ source: "jira" });
	await tasks.methods.setBackgroundChecks({ enabled: true });
	kernel.systemEvents.update({ suspended: true });
	await vi.advanceTimersByTimeAsync(600 * MINUTE);
	expect(run).toHaveBeenCalledTimes(1);
	kernel.systemEvents.update({ suspended: false, online: false });
	await vi.advanceTimersByTimeAsync(MINUTE);
	expect(run).toHaveBeenCalledTimes(1);
	kernel.systemEvents.update({ online: true });
	await vi.advanceTimersByTimeAsync(89 * MINUTE);
	expect(run).toHaveBeenCalledTimes(2);
});

it("catches up once at launch, when models are ready, only if a check was missed", async () => {
	vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
	const run = vi.fn(quiet);
	const first = await boot(run);
	await first.tasks.methods.connect({ source: "jira" });
	await first.tasks.methods.setBackgroundChecks({ enabled: true });
	await kernel.stop();
	vi.setSystemTime(Date.now() + 30 * MINUTE);
	await boot(run, first.storage);
	await vi.advanceTimersByTimeAsync(0);
	expect(run).toHaveBeenCalledTimes(1);
	await kernel.stop();
	vi.setSystemTime(Date.now() + 600 * MINUTE);
	const { tasks, loadModels } = await boot(run, first.storage, { modelsReady: false });
	await vi.advanceTimersByTimeAsync(MINUTE);
	expect(run).toHaveBeenCalledTimes(1);
	loadModels();
	await vi.advanceTimersByTimeAsync(89 * MINUTE);
	expect(run).toHaveBeenCalledTimes(2);
	expect(tasks.getState().background.enabled).toBe(true);
});

it("keeps background checks separate for each organization", async () => {
	vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
	const run = vi.fn(quiet);
	const { tasks, changeOrg } = await boot(run);
	await tasks.methods.connect({ source: "jira" });
	await tasks.methods.setBackgroundChecks({ enabled: true });
	changeOrg("other");
	expect(tasks.getState().background).toEqual({ enabled: false });
	await vi.advanceTimersByTimeAsync(600 * MINUTE);
	expect(run).toHaveBeenCalledTimes(1);
	changeOrg("team");
	await vi.advanceTimersByTimeAsync(0);
	expect(run).toHaveBeenCalledTimes(2);
});

it("does not check when no source is connected, and starts over with the next connection", async () => {
	vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
	const run = vi.fn(quiet);
	const { tasks } = await boot(run);
	await tasks.methods.connect({ source: "jira" });
	await tasks.methods.setBackgroundChecks({ enabled: true });
	await tasks.methods.disconnect({ source: "jira" });
	await vi.advanceTimersByTimeAsync(600 * MINUTE);
	expect(run).toHaveBeenCalledTimes(1);
	await tasks.methods.connect({ source: "jira" });
	await vi.advanceTimersByTimeAsync(89 * MINUTE);
	expect(run).toHaveBeenCalledTimes(2);
	await vi.advanceTimersByTimeAsync(MINUTE);
	expect(run).toHaveBeenCalledTimes(3);
});

it("keeps a queue saved before background checks existed, with them off", async () => {
	const run = vi.fn<DomainObjectMethodImpls<typeof Discovery>["run"]>(() => ({
		proposals: [issue],
		outcomes: [{ source: "jira", status: "complete" }],
	}));
	const first = await boot(run);
	await first.tasks.methods.connect({ source: "jira" });
	await kernel.stop();
	const [namespace, saved] = [...first.storage.saved.entries()][0]!;
	const { background: _, ...state } = (saved as { state: ActivityState }).state;
	first.storage.saved.set(namespace, { ...saved, state });
	const { tasks } = await boot(run, first.storage);
	expect(tasks.getState()).toMatchObject({ cards: [issue], background: { enabled: false } });
});

const asked = {
	source: "slack" as const,
	url: "https://team.slack.com/archives/C12/p1234567890123456",
};
const pull = (number: number) => ({
	source: "github" as const,
	url: `https://github.com/acme/app/pull/${number}`,
});
const task = (title: string, ...evidence: DiscoveryProposal["evidence"]) => ({
	...handoff,
	title,
	evidence,
});
const outcomes = (["slack", "github"] as const).map((source) => ({
	source,
	status: "complete" as const,
}));

it("replaces a message with the separate tasks it asks for, and keeps them apart", async () => {
	const run = vi
		.fn<DomainObjectMethodImpls<typeof Discovery>["run"]>()
		.mockResolvedValueOnce({ proposals: [task("Ask", asked)], outcomes })
		.mockResolvedValueOnce({
			proposals: [
				task("First", asked, pull(1)),
				task("Second", asked, pull(2)),
				{ ...task("Reply", asked), score: 90 },
			],
			outcomes,
		})
		.mockResolvedValueOnce({
			proposals: [task("First again", asked, pull(1)), task("Second again", asked, pull(2))],
			outcomes,
		});
	const { tasks } = await boot(run);
	const titles = () =>
		tasks
			.getState()
			.cards.map(({ title }) => title)
			.toSorted();
	await tasks.methods.connect({ source: "slack" });
	const [original] = tasks.getState().cards;
	await tasks.methods.refresh({});
	expect(titles()).toEqual(["First", "Reply", "Second"]);
	expect(tasks.getState().cards.filter(({ id }) => id === original!.id)).toHaveLength(1);
	await tasks.methods.refresh({});
	expect(titles()).toEqual(["First again", "Second again"]);
});

it("drops finished items from a group when a complete check names the rest again", async () => {
	const failed = [outcomes[0]!, { source: "github" as const, status: "failed" as const }];
	const run = vi
		.fn<DomainObjectMethodImpls<typeof Discovery>["run"]>()
		.mockResolvedValueOnce({ proposals: [task("Merge", asked, pull(1), pull(2))], outcomes })
		.mockResolvedValueOnce({ proposals: [task("Merge", asked, pull(2))], outcomes: failed })
		.mockResolvedValueOnce({ proposals: [task("Merge", pull(2), pull(3))], outcomes });
	const { tasks } = await boot(run);
	const urls = () =>
		tasks
			.getState()
			.cards.flatMap(({ evidence }) => evidence.map(({ url }) => url))
			.toSorted();
	await tasks.methods.connect({ source: "slack" });
	await tasks.methods.refresh({});
	expect(urls()).toEqual([pull(1).url, pull(2).url, asked.url]);
	await tasks.methods.refresh({});
	expect(urls()).toEqual([pull(2).url, pull(3).url, asked.url]);
});

it("gives this check's tasks a place before saved ones it never reread", async () => {
	const saved = Array.from({ length: 10 }, (_, index) => ({
		...task(`Saved ${index}`, pull(100 + index)),
		score: 90 - index,
	}));
	const unchecked = saved.flatMap(({ evidence }) => evidence.map(({ url }) => url));
	const run = vi
		.fn<DomainObjectMethodImpls<typeof Discovery>["run"]>()
		.mockResolvedValueOnce({ proposals: saved, outcomes })
		.mockResolvedValueOnce({
			proposals: [{ ...task("New", pull(1)), score: 20 }],
			outcomes,
			unchecked,
		});
	const { tasks } = await boot(run);
	await tasks.methods.connect({ source: "github" });
	await tasks.methods.refresh({});
	const titles = tasks.getState().cards.map(({ title }) => title);
	expect(titles).toHaveLength(10);
	expect(titles).toContain("New");
	expect(titles).not.toContain("Saved 9");
});

const session = (id: string): WorkSession => ({
	id,
	title: id,
	titleSource: "user",
	pinned: false,
	archived: false,
	archiveChangedAt: 0,
	workspaceId: null,
	branch: null,
	directory: null,
	chatIds: [],
	createdAt: 1,
	updatedAt: 1,
});
const found: DomainObjectMethodImpls<typeof Discovery>["run"] = ({ sources }) => ({
	proposals: [issue],
	outcomes: sources.map(({ source }) => ({ source, status: "complete" })),
});
async function diskStorage() {
	const root = await mkdtemp(path.join(tmpdir(), "kilo-activity-"));
	onTestFinished(() => rm(root, { recursive: true, force: true }));
	return createMemoryStorage(root);
}

it("keeps a task the person added, with its files, through checks and restarts", async () => {
	const storage = await diskStorage();
	const first = await boot(quiet, storage);
	const { id } = await first.tasks.methods.addTask({
		title: "Plan the offsite",
		note: "Ask Ada",
		workspaceId: "w-app",
		attachments: [{ name: "../menu.txt", mime: "text/plain", data: btoa("soup") }],
	});
	await first.tasks.methods.connect({ source: "jira" });
	await kernel.stop();
	const { tasks } = await boot(quiet, storage);
	const [card] = tasks.getState().cards;
	expect(card).toMatchObject({ id, manual: true, note: "Ask Ada", workspaceId: "w-app" });
	const [file] = card!.attachments!;
	expect(file).toMatchObject({ name: "menu.txt", size: 4 });
	const attachmentId = file!.id;
	expect(await tasks.methods.readAttachment({ id, attachmentId })).toEqual({
		name: "menu.txt",
		mime: "text/plain",
		data: btoa("soup"),
	});
	const saved = path.join(storage.dir, "attachments", attachmentId, "menu.txt");
	expect(await readFile(saved, "utf8")).toBe("soup");
	await tasks.methods.remove({ id });
	expect(tasks.getState().cards).toEqual([]);
	await expect(readFile(saved)).rejects.toMatchObject({ code: "ENOENT" });
});

it("clears what checks found without touching what the person added", async () => {
	const { tasks } = await boot(found);
	await tasks.methods.connect({ source: "jira" });
	const { id } = await tasks.methods.addTask({ title: "Mine", workspaceId: null });
	await tasks.methods.clear({});
	expect(tasks.getState().cards).toMatchObject([{ id }]);
});

it("keeps tasks without an account, and hands them to the one that signs in", async () => {
	const { tasks, changeOrg } = await boot(quiet, undefined, { signedIn: false });
	const { id } = await tasks.methods.addTask({ title: "Mine", workspaceId: null });
	await tasks.methods.snooze({ id, until: null });
	changeOrg("team");
	expect(tasks.getState()).toMatchObject({
		signedIn: true,
		cards: [{ id }],
		snoozed: { [id]: { until: null } },
	});
	changeOrg("other");
	expect(tasks.getState()).toMatchObject({ cards: [], snoozed: {} });
	changeOrg("team");
	expect(tasks.getState().cards).toMatchObject([{ id }]);
});

it("does not suggest started, snoozed or archived work again", async () => {
	const run = vi.fn(found);
	const { tasks } = await boot(run, undefined, { sessions: [session("s1")] });
	await tasks.methods.connect({ source: "jira" });
	const [{ id } = { id: "" }] = tasks.getState().cards;
	const unchanged = async () => {
		await tasks.methods.refresh({});
		expect(run.mock.lastCall![0]).toMatchObject({
			prior: [],
			handled: [{ source: "jira", url: link }],
		});
		expect(tasks.getState().cards).toMatchObject([{ id }]);
	};
	await tasks.methods.snooze({ id, until: null });
	await unchanged();
	await tasks.methods.unsnooze({ id });
	await tasks.methods.setArchived({ id, archived: true });
	await unchanged();
	await tasks.methods.startTask({ id, workSessionId: "s1" });
	expect(tasks.getState().cards[0]?.archivedAt).toBeUndefined();
	await unchanged();
});

it("keeps a found task unread through checks and restarts until the person opens or acts on it", async () => {
	const { tasks: before, storage } = await boot(found);
	await before.methods.connect({ source: "jira" });
	await before.methods.addTask({ title: "Mine", workspaceId: null });
	await before.methods.refresh({});
	await kernel.stop();
	const { tasks } = await boot(found, storage);
	const card = () => tasks.getState().cards.find(({ manual }) => !manual)!;
	expect(card().unread).toBe(true);
	expect(tasks.getState().cards.find(({ manual }) => manual)!.unread).toBeUndefined();
	await tasks.methods.markRead({ id: card().id });
	await tasks.methods.refresh({});
	expect(card().unread).toBeUndefined();

	const other = await boot(found);
	await other.tasks.methods.connect({ source: "jira" });
	const { id } = other.tasks.getState().cards[0]!;
	await other.tasks.methods.snooze({ id, until: null });
	await other.tasks.methods.unsnooze({ id });
	expect(other.tasks.getState().cards[0]!.unread).toBeUndefined();
});

it("still suggests new work from a message whose other request was handled", async () => {
	const url = handoff.evidence[0]!.url;
	const other = "https://team.atlassian.net/browse/APP-13";
	const run = vi
		.fn<DomainObjectMethodImpls<typeof Discovery>["run"]>()
		.mockResolvedValueOnce({
			proposals: [{ ...issue, evidence: [{ source: "slack", url }, ...issue.evidence] }],
			outcomes: [{ source: "slack", status: "complete" }],
		})
		.mockResolvedValueOnce({
			proposals: [
				{
					...issue,
					evidence: [
						{ source: "slack", url },
						{ source: "jira", url: other },
					],
				},
			],
			outcomes: [{ source: "slack", status: "complete" }],
		});
	const { tasks } = await boot(run);
	await tasks.methods.connect({ source: "slack" });
	const handled = tasks.getState().cards[0]!.id;
	await tasks.methods.setArchived({ id: handled, archived: true });
	await tasks.methods.refresh({});
	const open = tasks.getState().cards.filter((card) => card.id !== handled);
	expect(open).toMatchObject([{ evidence: [{ url }, { url: other }] }]);
});

it("brings a snoozed item back on time, and at once after sleeping through it", async () => {
	vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
	const first = await boot(quiet, undefined, { sessions: [session("s1")] });
	const { id } = await first.tasks.methods.addTask({ title: "Mine", workspaceId: null });
	await first.tasks.methods.snooze({ id, until: Date.now() + MINUTE });
	await first.tasks.methods.snooze({ id: "s1", until: Date.now() + 40 * 86400000 });
	await vi.advanceTimersByTimeAsync(MINUTE - 1);
	expect(Object.keys(first.tasks.getState().snoozed)).toEqual([id, "s1"]);
	await vi.advanceTimersByTimeAsync(1);
	expect(Object.keys(first.tasks.getState().snoozed)).toEqual(["s1"]);
	await vi.advanceTimersByTimeAsync(39 * 86400000);
	expect(Object.keys(first.tasks.getState().snoozed)).toEqual(["s1"]);
	await kernel.stop();
	vi.setSystemTime(Date.now() + 2 * 86400000);
	const { tasks } = await boot(quiet, first.storage, { sessions: [session("s1")] });
	expect(tasks.getState().snoozed).toEqual({});
});

it("rejects a snooze in the past or of something archived or gone", async () => {
	const { tasks } = await boot(quiet);
	const { id } = await tasks.methods.addTask({ title: "Mine", workspaceId: null });
	await expect(tasks.methods.snooze({ id, until: 1 })).rejects.toThrow(/future/);
	await tasks.methods.setArchived({ id, archived: true });
	await expect(tasks.methods.snooze({ id, until: null })).rejects.toThrow(/Restore/);
	await expect(tasks.methods.snooze({ id: "gone", until: null })).rejects.toThrow(/no longer/);
});

it("archives a started task through its work session, from either side", async () => {
	const { tasks, sessions, archiveSession } = await boot(quiet, undefined, {
		sessions: [session("s1"), session("s2")],
	});
	const { id } = await tasks.methods.addTask({ title: "Mine", workspaceId: null });
	await tasks.methods.startTask({ id, workSessionId: "s1" });
	await tasks.methods.setArchived({ id, archived: true });
	expect(sessions()[0]?.archived).toBe(true);
	await tasks.methods.setArchived({ id, archived: false });
	expect(sessions()[0]?.archived).toBe(false);
	await tasks.methods.snooze({ id, until: null });
	await tasks.methods.snooze({ id: "s2", until: null });
	archiveSession("s1");
	archiveSession("s2");
	expect(tasks.getState().snoozed).toEqual({});
});

it("puts a task back when its work session is deleted, now or while the app was closed", async () => {
	const first = await boot(quiet, undefined, { sessions: [session("s1"), session("s2")] });
	const a = await first.tasks.methods.addTask({ title: "A", workspaceId: null });
	const b = await first.tasks.methods.addTask({ title: "B", workspaceId: null });
	await first.tasks.methods.startTask({ id: a.id, workSessionId: "s1" });
	await first.tasks.methods.startTask({ id: b.id, workSessionId: "s2" });
	first.deleteSession("s1");
	const startedIn = (state: ActivityState, id: string) =>
		state.cards.find((card) => card.id === id)?.workSessionId;
	expect(startedIn(first.tasks.getState(), a.id)).toBeUndefined();
	expect(startedIn(first.tasks.getState(), b.id)).toBe("s2");
	await kernel.stop();
	const { tasks } = await boot(quiet, first.storage);
	expect(startedIn(tasks.getState(), b.id)).toBeUndefined();
});

it("keeps a started task but not its copied content when access to the source ends", async () => {
	const run = vi
		.fn<DomainObjectMethodImpls<typeof Discovery>["run"]>()
		.mockResolvedValueOnce({
			proposals: [
				{ ...issue, evidence: [{ source: "jira", url: link, issue: { summary: "Private" } }] },
			],
			outcomes: [{ source: "jira", status: "complete" }],
		})
		.mockResolvedValueOnce({ proposals: [], outcomes: [{ source: "jira", status: "reconnect" }] });
	const { tasks } = await boot(run, undefined, { sessions: [session("s1")] });
	await tasks.methods.connect({ source: "jira" });
	await tasks.methods.startTask({ id: tasks.getState().cards[0]!.id, workSessionId: "s1" });
	await tasks.methods.refresh({});
	expect(tasks.getState().cards).toMatchObject([
		{ workSessionId: "s1", evidence: [{ url: link }] },
	]);
	expect(JSON.stringify(tasks.getState().cards)).not.toContain("Private");
});

it("leaves a checkpoint older builds can still read", async () => {
	const { tasks, storage } = await boot(found);
	await tasks.methods.connect({ source: "jira" });
	await tasks.methods.addTask({ title: "Mine", workspaceId: null });
	const saved = [...storage.saved.values()].find((value) => "held" in value) as {
		state: ActivityState;
	};
	expect(saved.state.cards).toMatchObject([issue]);
	expect(saved.state.cards.every(({ evidence }) => evidence.length > 0)).toBe(true);
});

it("forgets a deleted suggestion except its links, and does not suggest it again", async () => {
	const run = vi.fn<DomainObjectMethodImpls<typeof Discovery>["run"]>(({ sources }) => ({
		proposals: [
			{ ...issue, evidence: [{ source: "jira", url: link, issue: { summary: "Private" } }] },
		],
		outcomes: sources.map(({ source }) => ({ source, status: "complete" })),
	}));
	const first = await boot(run);
	await first.tasks.methods.connect({ source: "jira" });
	const { id } = first.tasks.getState().cards[0]!;
	await first.tasks.methods.snooze({ id, until: null });
	await first.tasks.methods.remove({ id });
	expect(first.tasks.getState().snoozed).toEqual({});
	await expect(first.tasks.methods.snooze({ id, until: null })).rejects.toThrow(/no longer/);
	await kernel.stop();
	const { tasks } = await boot(run, first.storage);
	await tasks.methods.refresh({});
	expect(run.mock.lastCall![0].handled).toEqual([{ source: "jira", url: link }]);
	expect(tasks.getState().cards).toMatchObject([{ id, deleted: true }]);
	expect(JSON.stringify(tasks.getState().cards)).not.toMatch(
		new RegExp(`Private|${issue.title}|${issue.why}`),
	);
});

it("deletes a task together with its work session, or neither", async () => {
	const { tasks, sessions, removeSession } = await boot(quiet, undefined, {
		sessions: [session("s1"), session("s2")],
	});
	const { id } = await tasks.methods.addTask({ title: "Mine", workspaceId: null });
	await tasks.methods.startTask({ id, workSessionId: "s1" });
	removeSession.mockRejectedValueOnce(new Error("busy") as never);
	await expect(tasks.methods.remove({ id })).rejects.toThrow();
	expect(tasks.getState().cards).toMatchObject([{ id, workSessionId: "s1" }]);

	const seen: ActivityState["cards"][] = [];
	tasks.subscribe((state) => seen.push(state.cards));
	await tasks.methods.remove({ id, worktree: "delete" });
	expect(removeSession.mock.lastCall?.[0]).toEqual({ id: "s1", removeCopy: true });
	expect(tasks.getState().cards).toEqual([]);
	expect(seen.flat().every(({ workSessionId }) => workSessionId === "s1")).toBe(true);

	removeSession.mockImplementationOnce(() => ({ deleted: true, copyError: "It is locked." }));
	expect(await tasks.methods.remove({ id: "s2", worktree: "delete" })).toEqual({
		worktreeError: "It is locked.",
	});
	expect(sessions().map((item) => item.id)).toEqual(["s2"]);
});
