import { afterEach, describe, expect, it, vi } from "vitest";

import {
	definePlugin,
	KernelError,
	type DomainObjectHandle,
	type DomainObjectMethodImpls,
	type DomainObjectProvider,
	type PluginSdk,
} from "@kilo-desktop/kernel";
import { createMemoryStorage } from "@kilo-desktop/kernel/testing";

import type { ChatSummary } from "@kilo-desktop/plugin-core/contracts";
import type { WorkSession } from "@kilo-desktop/plugin-work-sessions/contracts";

import {
	branchEntryKey,
	PullRequests,
	Repositories,
	workSessionPullRequestEntry,
	type GithubCliStatus,
	type PullRequest,
	type PullRequestContext,
	type PullRequestSnapshot,
} from "../../contracts";
import type {
	CreatePullRequestInput,
	DirectoryBranch,
	PullRequestSource,
} from "../shared/pull-request-source";
import {
	bootGitMain,
	chat,
	settle,
	stopGitMains,
	workSession as session,
	type MemoryStorage,
} from "../test-boot";
import { activatePullRequests } from ".";

const WAIT = { timeout: 5_000 };

/** `vi.waitFor` without its interval, for tests that fake `setInterval`. */
async function eventually(assertion: () => void): Promise<void> {
	const deadline = Date.now() + WAIT.timeout;
	for (;;) {
		try {
			assertion();
			return;
		} catch (error) {
			if (Date.now() > deadline) throw error;
			await new Promise((resolve) => setTimeout(resolve, 10));
		}
	}
}

afterEach(async () => {
	vi.useRealTimers();
	await stopGitMains();
});

const PULL_REQUEST: PullRequest = {
	number: 12,
	url: "https://github.com/acme/app/pull/12",
	title: "Fix login",
	baseBranch: "main",
	headBranch: "kilo/fix",
	state: "open",
	isDraft: false,
};

function snapshot(patch: Partial<PullRequestSnapshot> = {}): PullRequestSnapshot {
	return {
		identity: "kilo/fix|abc",
		branch: "kilo/fix",
		repository: "acme/app",
		parentRepository: null,
		pullRequest: PULL_REQUEST,
		githubStatus: "ready",
		...patch,
	};
}

/** `gh` lookups answered from a table, recorded. */
class FakeLookups implements PullRequestSource {
	readonly answers = new Map<string, PullRequestSnapshot>();
	readonly single: string[] = [];
	readonly batches: string[][] = [];
	failBatch = false;

	async snapshot(directory: string) {
		this.single.push(directory);
		const answer = this.answers.get(directory);
		if (!answer) throw new Error("gh failed");
		return answer;
	}
	async snapshots(directories: readonly string[]) {
		this.batches.push([...directories]);
		if (this.failBatch) throw new Error("graphql failed");
		return directories.map((directory) => ({
			directory,
			snapshot: this.answers.get(directory) ?? null,
		}));
	}

	/** The branch checked out in every folder; null stands for the default one. */
	branch: string | null = null;
	branchReads = 0;
	readonly byBranch = new Map<string, PullRequestSnapshot>();
	readonly singleBranches: string[] = [];
	readonly branchBatches: string[][] = [];

	/** Answers `workBranch` in place of `branch`, for reads that take a while. */
	readBranch: (() => Promise<string | null>) | null = null;

	async workBranch() {
		this.branchReads += 1;
		return this.readBranch ? this.readBranch() : this.branch;
	}
	async branchSnapshot({ branch }: DirectoryBranch) {
		this.singleBranches.push(branch);
		const answer = this.byBranch.get(branch);
		if (!answer) throw new Error("gh failed");
		return answer;
	}
	async branchSnapshots(branches: readonly DirectoryBranch[]) {
		this.branchBatches.push(branches.map(({ branch }) => branch));
		if (this.failBatch) throw new Error("graphql failed");
		return branches.map(({ branch }) => this.byBranch.get(branch) ?? null);
	}

	/** What `create` makes; null fails it. */
	created: PullRequest | null = PULL_REQUEST;
	readonly creations: CreatePullRequestInput[] = [];

	github: GithubCliStatus = "ready";
	readonly githubChecks: boolean[] = [];

	async githubStatus(force: boolean) {
		this.githubChecks.push(force);
		return this.github;
	}
	async context(): Promise<PullRequestContext> {
		return CONTEXT;
	}
	async create(input: CreatePullRequestInput) {
		this.creations.push(input);
		if (!this.created) throw new KernelError("BUSINESS", "gh pr create failed");
		return this.created;
	}
}

const CONTEXT: PullRequestContext = {
	commitSummary: "abc Fix",
	diffSummary: "1 file",
	diffPatch: "+a",
	recentCommitSubjects: ["Fix"],
	pullRequestTemplate: null,
};

/** Creates `pullRequest` for `branch`, as the work session's header does. */
function createFrom(
	host: { pullRequests: DomainObjectHandle<typeof PullRequests>; lookups: FakeLookups },
	input: { directory: string; branch: string; pullRequest: PullRequest; workSessionId?: string },
) {
	host.lookups.created = input.pullRequest;
	return host.pullRequests.methods.create({
		directory: input.directory,
		baseBranch: "main",
		headBranch: input.branch,
		title: "Title",
		body: "Body",
		...(input.workSessionId ? { workSessionId: input.workSessionId } : {}),
	});
}

async function boot(
	options: {
		sessions?: WorkSession[];
		lookups?: FakeLookups;
		storage?: MemoryStorage;
		withoutWorkSessions?: boolean;
		chats?: ChatSummary[];
		/** Another area of kilo.git's main. */
		beside?: (sdk: PluginSdk) => void;
	} = {},
) {
	const lookups = options.lookups ?? new FakeLookups();
	const host = await bootGitMain({
		entry: definePlugin({
			register: (sdk) => {
				options.beside?.(sdk);
				activatePullRequests(sdk, { source: lookups });
			},
		}),
		core: options.chats ? { chats: options.chats } : null,
		workSessions: options.withoutWorkSessions ? null : { workSessions: options.sessions ?? [] },
		...(options.storage ? { storage: options.storage } : {}),
	});
	const pullRequests = host.kernel.kernelSdk.domainObjects.get(PullRequests)!;
	return {
		kernel: host.kernel,
		core: host.core,
		lookups,
		storage: host.storage,
		pullRequests,
		state: () => pullRequests.getState(),
		setSessions: (list: WorkSession[]) => host.workSessions!.setWorkSessions(list),
	};
}

const SESSIONS = [
	session("local"),
	session("worktree", { branch: "kilo/fix", directory: "/app/.kilo/worktrees/fix" }),
	session("shares-checkout"),
	session("unscoped", { workspaceId: null, directory: "/chats/x" }),
];

describe("kilo.git/pull-requests", () => {
	it("looks every session directory up in one batch once a window is visible", async () => {
		const lookups = new FakeLookups();
		lookups.answers.set("/app/.kilo/worktrees/fix", snapshot());
		const host = await boot({ sessions: SESSIONS, lookups });
		expect(lookups.batches).toEqual([]);

		await host.pullRequests.methods.setActive({ windowId: "main", directories: [], visible: true });

		await vi.waitFor(
			() =>
				expect(host.state().byDirectory["/app/.kilo/worktrees/fix"]?.snapshot.pullRequest).toEqual(
					PULL_REQUEST,
				),
			WAIT,
		);
		expect(lookups.batches[0]).toEqual(["/app", "/app/.kilo/worktrees/fix"]);
		expect(host.state().githubStatus?.status).toBe("ready");
	});

	it("falls back to single lookups for directories the batch left unanswered", async () => {
		const lookups = new FakeLookups();
		lookups.failBatch = true;
		lookups.answers.set("/app", snapshot({ branch: "main", pullRequest: null }));
		const host = await boot({ sessions: [session("local")], lookups });

		await host.pullRequests.methods.setActive({ windowId: "main", directories: [], visible: true });

		await vi.waitFor(() => expect(host.state().byDirectory["/app"]).toBeDefined(), WAIT);
		expect(lookups.single).toEqual(["/app"]);
	});

	it("keeps the last snapshot while the GitHub CLI is unusable", async () => {
		const lookups = new FakeLookups();
		lookups.answers.set("/app", snapshot());
		const host = await boot({ sessions: [session("local")], lookups });
		await host.pullRequests.methods.setActive({ windowId: "main", directories: [], visible: true });
		await vi.waitFor(() => expect(host.state().byDirectory["/app"]).toBeDefined(), WAIT);

		lookups.answers.set("/app", snapshot({ pullRequest: null, githubStatus: "unauthenticated" }));
		await host.pullRequests.methods.refresh({ directory: "/app" });

		await vi.waitFor(() => expect(host.state().githubStatus?.status).toBe("unauthenticated"), WAIT);
		expect(host.state().byDirectory["/app"]?.snapshot.pullRequest).toEqual(PULL_REQUEST);
	});

	it("polls the directories a visible window shows every 15 seconds", async () => {
		const lookups = new FakeLookups();
		lookups.answers.set("/app", snapshot({ branch: "main", pullRequest: null }));
		lookups.answers.set("/app/.kilo/worktrees/fix", snapshot());
		const host = await boot({ sessions: SESSIONS, lookups });
		vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
		await host.pullRequests.methods.setActive({
			windowId: "main",
			directories: ["/app/.kilo/worktrees/fix"],
			visible: true,
		});
		await eventually(() => expect(host.state().byDirectory["/app"]).toBeDefined());
		await new Promise((resolve) => setTimeout(resolve, 20));

		vi.advanceTimersByTime(15_000);

		await eventually(() => expect(lookups.batches.at(-1)).toEqual(["/app/.kilo/worktrees/fix"]));
	});

	it("looks a directory up again as soon as its branch changes", async () => {
		const lookups = new FakeLookups();
		lookups.answers.set("/app", snapshot({ branch: "main", pullRequest: null }));
		let repositories!: DomainObjectProvider<typeof Repositories>;
		const host = await boot({
			sessions: [session("local")],
			lookups,
			beside: (sdk) => {
				repositories = sdk.domainObjects.provide(Repositories, () => ({
					initialState: { byDirectory: {} },
					methods: {} as DomainObjectMethodImpls<typeof Repositories>,
				}));
			},
		});
		await host.pullRequests.methods.setActive({ windowId: "main", directories: [], visible: true });
		await vi.waitFor(() => expect(host.state().byDirectory["/app"]).toBeDefined(), WAIT);

		lookups.answers.set("/app", snapshot({ branch: "kilo/fix" }));
		repositories.emit("branch-changed", {
			directory: "/app",
			branch: "kilo/fix",
			previous: "main",
		});

		await vi.waitFor(
			() => expect(host.state().byDirectory["/app"]?.snapshot.pullRequest).toEqual(PULL_REQUEST),
			WAIT,
		);

		// Nothing is asked of GitHub for a hidden app; becoming visible catches up.
		await host.pullRequests.methods.setActive({
			windowId: "main",
			directories: [],
			visible: false,
		});
		const asked = lookups.single.length;
		repositories.emit("branch-changed", {
			directory: "/app",
			branch: "main",
			previous: "kilo/fix",
		});
		await settle(20);
		expect(lookups.single).toHaveLength(asked);
	});

	it("checks the GitHub CLI when asked, and records the answer", async () => {
		const host = await boot({ sessions: SESSIONS });
		host.lookups.github = "unauthenticated";

		await expect(host.pullRequests.methods.checkGithub({})).resolves.toBe("unauthenticated");
		expect(host.state().githubStatus?.status).toBe("unauthenticated");

		host.lookups.github = "ready";
		await expect(host.pullRequests.methods.checkGithub({ force: true })).resolves.toBe("ready");
		expect(host.state().githubStatus?.status).toBe("ready");
		expect(host.lookups.githubChecks).toEqual([false, true]);
	});

	it("describes what a pull request would contain", async () => {
		const host = await boot({ sessions: SESSIONS });

		await expect(
			host.pullRequests.methods.context({ directory: "/app", baseBranch: "main" }),
		).resolves.toEqual(CONTEXT);
	});

	it("creates a pull request and announces it", async () => {
		const host = await boot({ sessions: SESSIONS });
		const announced: unknown[] = [];
		host.pullRequests.on("created", (event) => announced.push(event));

		await expect(
			createFrom(host, {
				directory: "/app",
				branch: "feature",
				pullRequest: PULL_REQUEST,
				workSessionId: "local",
			}),
		).resolves.toEqual(PULL_REQUEST);

		expect(host.lookups.creations).toEqual([
			{
				directory: "/app",
				baseBranch: "main",
				headBranch: "feature",
				title: "Title",
				body: "Body",
			},
		]);
		expect(announced).toEqual([
			{ directory: "/app", pullRequest: PULL_REQUEST, workSessionId: "local" },
		]);
	});

	it("records and announces nothing when creating fails", async () => {
		const host = await boot({ sessions: SESSIONS });
		const announced: unknown[] = [];
		host.pullRequests.on("created", (event) => announced.push(event));
		host.lookups.created = null;

		await expect(
			host.pullRequests.methods.create({
				directory: "/app",
				baseBranch: "main",
				headBranch: "feature",
				title: "Title",
				body: "",
			}),
		).rejects.toMatchObject({ code: "BUSINESS" });

		expect(host.state().byDirectory).toEqual({});
		expect(announced).toEqual([]);
	});

	it("shows a pull request just created, then drops directories no session uses", async () => {
		const storage = createMemoryStorage();
		const host = await boot({ sessions: SESSIONS, storage });

		await createFrom(host, {
			directory: "/app",
			branch: "feature",
			pullRequest: PULL_REQUEST,
		});

		expect(host.state().byDirectory["/app"]).toMatchObject({
			snapshot: { branch: "feature", pullRequest: PULL_REQUEST, githubStatus: "ready" },
			createdAt: expect.any(Number),
		});
		expect(JSON.stringify(storage.saved.get("pull-requests"))).toContain("feature");

		host.setSessions([session("worktree", { directory: "/app/.kilo/worktrees/fix" })]);
		await vi.waitFor(() => expect(host.state().byDirectory["/app"]).toBeUndefined(), WAIT);
	});

	it("restores saved snapshots younger than a day", async () => {
		const storage = createMemoryStorage();
		storage.saved.set("pull-requests", {
			byDirectory: {
				"/app": { snapshot: snapshot(), updatedAt: Date.now() - 1_000 },
				"/old": { snapshot: snapshot(), updatedAt: Date.now() - 25 * 60 * 60_000 },
				"/broken": { updatedAt: Date.now() },
			},
		});

		const host = await boot({ storage });

		expect(Object.keys(host.state().byDirectory)).toEqual(["/app"]);
	});

	it("drops a closed window's report and syncs again when a window becomes visible", async () => {
		const lookups = new FakeLookups();
		lookups.answers.set("/app", snapshot({ branch: "main", pullRequest: null }));
		const host = await boot({ sessions: [session("local")], lookups });
		host.kernel.windowEvents.opened("main", { role: "main" });
		await host.pullRequests.methods.setActive({ windowId: "main", directories: [], visible: true });
		await vi.waitFor(() => expect(lookups.batches).toHaveLength(1), WAIT);

		host.kernel.windowEvents.closed("main");
		await host.pullRequests.methods.setActive({
			windowId: "other",
			directories: [],
			visible: false,
		});
		await host.pullRequests.methods.setActive({
			windowId: "other",
			directories: [],
			visible: true,
		});

		await vi.waitFor(() => expect(lookups.batches).toHaveLength(2), WAIT);
	});

	it("looks a directory up again after 2 and 8 seconds when asked to settle", async () => {
		const lookups = new FakeLookups();
		lookups.answers.set("/app", snapshot());
		const host = await boot({ sessions: [session("local")], lookups });
		await host.pullRequests.methods.setActive({ windowId: "main", directories: [], visible: true });
		await vi.waitFor(() => expect(host.state().byDirectory["/app"]).toBeDefined(), WAIT);
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

		await host.pullRequests.methods.refresh({ directory: "/app", settle: true });
		await vi.advanceTimersByTimeAsync(8_000);

		expect(lookups.single).toEqual(["/app", "/app", "/app"]);
	});

	it("works without kilo.work-sessions, looking nothing up", async () => {
		const host = await boot({ withoutWorkSessions: true });

		await host.pullRequests.methods.setActive({ windowId: "main", directories: [], visible: true });
		await host.pullRequests.methods.refresh({ directory: "/app" });
		await new Promise((resolve) => setTimeout(resolve, 20));

		expect(host.lookups.batches).toEqual([]);
		expect(host.lookups.single).toEqual([]);
		expect(host.state().byDirectory).toEqual({});
	});
});

describe("work sessions sharing a checkout", () => {
	const FIRST = session("first", { chatIds: ["c1"] });
	const SECOND = session("second", { chatIds: ["c2"] });
	const CHATS = [
		chat("c1", "/app", { workSessionId: "first" }),
		chat("c2", "/app", { workSessionId: "second" }),
		chat("sub", "/app", { workSessionId: "first", parentId: "c1" }),
	];
	const pullRequestFor = (branch: string, number: number) =>
		snapshot({ branch, pullRequest: { ...PULL_REQUEST, number, headBranch: branch } });

	/** A pull request created from the first work session's header. */
	const created = (branch: string, number: number) => ({
		directory: "/app",
		branch,
		pullRequest: { ...PULL_REQUEST, number, headBranch: branch },
		workSessionId: "first",
	});

	async function bootShared(storage?: MemoryStorage) {
		const lookups = new FakeLookups();
		lookups.answers.set("/app", snapshot({ branch: "main", pullRequest: null }));
		lookups.byBranch.set("first-task", pullRequestFor("first-task", 1));
		lookups.byBranch.set("second-task", pullRequestFor("second-task", 2));
		const host = await boot({
			sessions: [FIRST, SECOND],
			chats: CHATS,
			lookups,
			...(storage ? { storage } : {}),
		});
		const numberOf = (workSession: WorkSession) =>
			workSessionPullRequestEntry(host.state(), workSession, "/app")?.snapshot.pullRequest?.number;
		const branches = () => host.state().sessionBranches;
		await host.pullRequests.methods.setActive({ windowId: "main", directories: [], visible: true });
		await vi.waitFor(() => expect(host.state().byDirectory["/app"]).toBeDefined(), WAIT);
		return { ...host, core: host.core!, numberOf, branches };
	}

	it("each keep the pull request of the branch they last worked on", async () => {
		const { core, kernel, lookups, numberOf, branches } = await bootShared();
		expect(numberOf(FIRST)).toBeUndefined();

		// The agent creates the branch during the turn, after the message was sent.
		core.send("c1", "start");
		await vi.waitFor(() => expect(branches()).toEqual({ first: null }), WAIT);
		lookups.branch = "first-task";
		core.turnEnded("c1");
		await vi.waitFor(() => expect(numberOf(FIRST)).toBe(1), WAIT);
		expect(numberOf(SECOND)).toBeUndefined();

		lookups.branch = "second-task";
		core.send("c2", "start");
		await vi.waitFor(() => expect(numberOf(SECOND)).toBe(2), WAIT);
		expect(numberOf(FIRST)).toBe(1);

		// Returning to the default branch is not a new task.
		lookups.branch = null;
		const reads = lookups.branchReads;
		core.turnEnded("sub");
		core.send("c1", "back to main");
		await vi.waitFor(() => expect(lookups.branchReads).toBe(reads + 1), WAIT);
		await kernel.flush();
		expect(branches()).toEqual({ first: "first-task", second: "second-task" });
	});

	it("record the branch of a pull request created from them", async () => {
		const { lookups, pullRequests, numberOf } = await bootShared();

		await createFrom(
			{ pullRequests, lookups },
			{
				directory: "/app",
				branch: "from-header",
				pullRequest: { ...PULL_REQUEST, number: 3, headBranch: "from-header" },
				workSessionId: "first",
			},
		);

		expect(numberOf(FIRST)).toBe(3);
		expect(numberOf(SECOND)).toBeUndefined();
	});

	it("fall back to single lookups for branches the batch left unanswered", async () => {
		const { core, lookups, numberOf } = await bootShared();
		lookups.failBatch = true;
		lookups.branch = "first-task";

		core.send("c1", "start");

		await vi.waitFor(() => expect(numberOf(FIRST)).toBe(1), WAIT);
		expect(lookups.singleBranches).toEqual(["first-task"]);
	});

	it("keep their branches across restarts, and drop them with the session", async () => {
		const storage = createMemoryStorage();
		storage.saved.set("pull-requests", {
			sessionBranches: { first: "first-task", second: null, gone: "old", broken: 3 },
		});
		const { numberOf, branches, setSessions, state } = await bootShared(storage);

		expect(branches()).toEqual({ first: "first-task", second: null });
		await vi.waitFor(() => expect(numberOf(FIRST)).toBe(1), WAIT);

		setSessions([SECOND]);
		await vi.waitFor(() => expect(branches()).toEqual({ second: null }), WAIT);
		expect(state().byBranch[branchEntryKey("/app", "first-task")]).toBeUndefined();
	});

	it("ignore a branch read overtaken by a later one, however many have finished since", async () => {
		const { core, kernel, lookups, branches } = await bootShared();
		const reads: ((branch: string | Error) => void)[] = [];
		lookups.readBranch = () =>
			new Promise((resolve, reject) => {
				reads.push((branch) => (branch instanceof Error ? reject(branch) : resolve(branch)));
			});
		const read = async () => {
			const count = reads.length;
			core.send("c1", "go");
			await vi.waitFor(() => expect(reads).toHaveLength(count + 1), WAIT);
		};

		await read();
		await read();
		reads[1]!("second-task");
		await vi.waitFor(() => expect(branches()).toEqual({ first: "second-task" }), WAIT);
		await read();
		reads[0]!("stale");
		reads[2]!("first-task");
		await vi.waitFor(() => expect(branches()).toEqual({ first: "first-task" }), WAIT);

		await read();
		await read();
		reads[4]!(new Error("not a repository"));
		reads[3]!("stale");
		await kernel.flush();
		expect(branches()).toEqual({ first: "first-task" });
	});

	it("keep the branch of a created pull request over a read that began before it", async () => {
		const { core, kernel, lookups, pullRequests, branches } = await bootShared();
		let answer = (_branch: string) => {};
		lookups.readBranch = () => new Promise((resolve) => (answer = resolve));
		core.send("c1", "go");
		await vi.waitFor(() => expect(lookups.branchReads).toBe(1), WAIT);

		await createFrom({ pullRequests, lookups }, created("from-header", 3));
		answer("stale");

		await kernel.flush();
		expect(branches()).toEqual({ first: "from-header" });
	});

	it("show a created pull request until GitHub finds it", async () => {
		const { lookups, pullRequests, numberOf } = await bootShared();
		lookups.byBranch.set("from-header", snapshot({ branch: "from-header", pullRequest: null }));

		await createFrom({ pullRequests, lookups }, created("from-header", 3));

		await vi.waitFor(() => expect(lookups.branchBatches).toContainEqual(["from-header"]), WAIT);
		// The checkout moves on, leaving only the branch's own lookup.
		lookups.answers.set("/app", snapshot({ branch: "elsewhere", pullRequest: null }));
		await pullRequests.methods.refresh({ directory: "/app" });
		await vi.waitFor(
			() => expect(pullRequests.getState().byDirectory["/app"]?.snapshot.branch).toBe("elsewhere"),
			WAIT,
		);
		expect(numberOf(FIRST)).toBe(3);
	});

	it("don't take the branch of another one, nor give up an open pull request", async () => {
		const { core, lookups, pullRequests, numberOf, branches } = await bootShared();
		lookups.branch = "second-task";
		core.send("c2", "start");
		await vi.waitFor(() => expect(numberOf(SECOND)).toBe(2), WAIT);

		await createFrom({ pullRequests, lookups }, created("second-task", 2));
		expect(branches()).toEqual({ second: "second-task" });

		lookups.branch = "first-task";
		core.send("c1", "start");
		await vi.waitFor(() => expect(numberOf(FIRST)).toBe(1), WAIT);
		await createFrom({ pullRequests, lookups }, created("from-header", 3));
		expect(branches()).toEqual({ first: "first-task", second: "second-task" });
	});

	it("poll the branch of the one a visible window shows every 15 seconds", async () => {
		const storage = createMemoryStorage();
		storage.saved.set("pull-requests", {
			sessionBranches: { first: "first-task", second: "second-task" },
		});
		vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
		const lookups = new FakeLookups();
		lookups.answers.set("/app", snapshot({ branch: "main", pullRequest: null }));
		lookups.byBranch.set("first-task", pullRequestFor("first-task", 1));
		lookups.byBranch.set("second-task", pullRequestFor("second-task", 2));
		const { pullRequests, state } = await boot({ sessions: [FIRST, SECOND], lookups, storage });
		await pullRequests.methods.setActive({
			windowId: "main",
			directories: ["/app"],
			visible: true,
			workSessionId: "first",
		});
		await eventually(() => expect(Object.keys(state().byBranch)).toHaveLength(2));
		await new Promise((resolve) => setTimeout(resolve, 20));

		vi.advanceTimersByTime(15_000);

		await eventually(() => expect(lookups.branchBatches.at(-1)).toEqual(["first-task"]));
	});
});
