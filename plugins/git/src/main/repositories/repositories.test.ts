import { afterEach, describe, expect, it, vi } from "vitest";

import { definePlugin, type DomainObjectProvider } from "@kilo-desktop/kernel";
import type { FileWatcher, WorkSession } from "@kilo-desktop/plugin-work-sessions/contracts";

import { Repositories, type GitRepositoryType, type GitStatus } from "../../contracts";
import { bootGitMain, settle, stopGitMains, workSession } from "../test-boot";
import {
	activateRepositories,
	type RepositoriesArea,
	type RepositoryActions,
	type RepositorySource,
} from ".";

const WAIT = { timeout: 5_000 };
/** Longer than the change debounce, for checking that nothing was read. */
const QUIET_MS = 150;
const WORKTREE = "/app/.kilo/worktrees/fix";
const SESSIONS = [workSession("local"), workSession("worktree", { directory: WORKTREE })];

/** Git's actions are covered with the real service; none run here. */
const NO_ACTIONS = {} as RepositoryActions;

afterEach(stopGitMains);

/** Git over folders the test describes, recording what is read. */
class FakeGit implements RepositorySource {
	readonly branches = new Map<string, string | null>([
		["/app", "main"],
		[WORKTREE, "kilo/fix"],
	]);
	readonly files = new Map<string, number>();
	readonly reads: string[] = [];
	failStatus = false;
	/** The folder `type` fails for. */
	failType: string | null = null;
	bare: string | null = null;
	/** Holds the next `status` until released. */
	hold: Promise<void> | null = null;

	#read(what: string, directory: string) {
		this.reads.push(`${what} ${directory}`);
	}
	count(read: string) {
		return this.reads.filter((entry) => entry === read).length;
	}
	async type(directory: string): Promise<GitRepositoryType> {
		this.#read("type", directory);
		if (directory === "/outside" || directory === this.failType)
			throw new Error("not in a workspace");
		if (directory === this.bare) return { kind: "bare" };
		if (!this.branches.has(directory)) return { kind: "missing" };
		return {
			kind: "regular",
			topLevelWorkingDirectory: directory,
			gitDir: directory === WORKTREE ? "/app/.git/worktrees/fix" : `${directory}/.git`,
		};
	}
	async branch(directory: string) {
		this.#read("branch", directory);
		return this.branches.get(directory) ?? null;
	}
	async details(directory: string) {
		this.#read("details", directory);
		return { originUrl: "git@github.com:acme/app.git", defaultBranch: "origin/main" };
	}
	async status(directory: string): Promise<GitStatus> {
		this.#read("status", directory);
		const held = this.hold;
		this.hold = null;
		await held;
		if (this.failStatus) throw new Error("index file corrupt");
		const branch = this.branches.get(directory);
		return {
			exists: true,
			doConflictedFilesExist: false,
			...(branch ? { currentBranch: branch } : {}),
			currentUpstreamBranch: `origin/${branch}`,
			branchAheadBehind: { ahead: 2, behind: 1 },
			workingDirectory: {
				files: Array.from({ length: this.files.get(directory) ?? 0 }, (_, index) => ({
					path: `${index}.txt`,
					status: { kind: "Modified" as const },
				})),
			},
		};
	}
	async lines(directory: string) {
		this.#read("lines", directory);
		return { additions: 3, deletions: 1 };
	}
}

async function boot(options: { sessions?: WorkSession[]; git?: FakeGit } = {}) {
	const git = options.git ?? new FakeGit();
	let area!: RepositoriesArea;
	const host = await bootGitMain({
		core: null,
		workSessions: { workSessions: options.sessions ?? SESSIONS },
		entry: definePlugin({
			register: (sdk) =>
				void (area = activateRepositories(sdk, { source: git, actions: NO_ACTIONS })),
		}),
	});
	const repositories = host.kernel.kernelSdk.domainObjects.get(Repositories)!;
	const changes: unknown[] = [];
	repositories.on("branch-changed", (event) => changes.push(event));
	const files: DomainObjectProvider<typeof FileWatcher> = host.workSessions!.fileWatcher();
	return {
		git,
		area,
		repositories,
		changes,
		at: (directory: string) => repositories.getState().byDirectory[directory],
		show: (directories: string[], visible = true) =>
			repositories.methods.setShown({ windowId: "main", directories, visible }),
		changeFiles: (...paths: string[]) =>
			files.emit("changed", {
				root: "/app",
				changes: paths.map((path) => ({ path, type: "update" as const })),
			}),
		setSessions: (list: WorkSession[]) => host.workSessions!.setWorkSessions(list),
	};
}

type Host = Awaited<ReturnType<typeof boot>>;

async function showWorktree(host: Host) {
	await host.show([WORKTREE]);
	await vi.waitFor(() => {
		expect(host.at(WORKTREE)?.workingTree?.lines).toBeTruthy();
		expect(host.at("/app")).toBeDefined();
	}, WAIT);
}

describe("kilo.git/repositories", () => {
	it("reads nothing before a window is visible", async () => {
		const host = await boot();

		await host.show([WORKTREE], false);
		host.changeFiles("/app/.git/HEAD");
		await settle(QUIET_MS);

		expect(host.git.reads).toEqual([]);
		expect(host.repositories.getState().byDirectory).toEqual({});
	});

	it("shows every open folder's branch, and what changed only in the one on screen", async () => {
		const host = await boot();
		host.git.files.set(WORKTREE, 2);

		await showWorktree(host);

		expect(host.at(WORKTREE)).toEqual({
			kind: "regular",
			mainDirectory: "/app",
			rootDirectory: WORKTREE,
			gitDirectory: "/app/.git/worktrees/fix",
			branch: "kilo/fix",
			defaultBranch: "main",
			originUrl: "git@github.com:acme/app.git",
			observedAt: expect.any(Number),
			workingTree: {
				upstream: "origin/kilo/fix",
				ahead: 2,
				behind: 1,
				filesChanged: 2,
				lines: { additions: 3, deletions: 1 },
				observedAt: expect.any(Number),
			},
		});
		expect(host.at("/app")).toMatchObject({ branch: "main", workingTree: null });
		expect(host.git.count("status /app")).toBe(0);
	});

	it("sees a background session switch branch, reading only its branch", async () => {
		const host = await boot();
		await showWorktree(host);

		host.git.branches.set("/app", "feature");
		host.changeFiles("/app/.git/HEAD");

		await vi.waitFor(() => expect(host.at("/app")?.branch).toBe("feature"), WAIT);
		expect(host.changes).toEqual([{ directory: "/app", branch: "feature", previous: "main" }]);
		expect(host.git.count("status /app")).toBe(0);
	});

	it("sees a background worktree's HEAD change in its main repository", async () => {
		const host = await boot();
		await host.show([]);
		await vi.waitFor(() => expect(host.at(WORKTREE)).toBeDefined(), WAIT);

		host.git.branches.set(WORKTREE, null);
		host.changeFiles("/app/.git/worktrees/fix/HEAD");

		await vi.waitFor(() => expect(host.at(WORKTREE)?.branch).toBeNull(), WAIT);
		expect(host.changes).toEqual([{ directory: WORKTREE, branch: null, previous: "kilo/fix" }]);
	});

	it("reads only what changed for an edit on screen, and nothing for one in the background", async () => {
		const host = await boot();
		await showWorktree(host);
		const before = [...host.git.reads];

		host.git.files.set(WORKTREE, 5);
		host.changeFiles(`${WORKTREE}/src/a.ts`);
		await vi.waitFor(() => expect(host.at(WORKTREE)?.workingTree?.filesChanged).toBe(5), WAIT);
		host.changeFiles("/app/src/b.ts", "/app/.git/refs/heads/main.lock");
		await settle(QUIET_MS);

		expect(host.git.reads.slice(before.length).sort()).toEqual([
			`lines ${WORKTREE}`,
			`status ${WORKTREE}`,
		]);
		expect(host.changes).toEqual([]);
	});

	it("reads once more after a change that lands mid-read, however many there were", async () => {
		const host = await boot();
		await showWorktree(host);
		const before = host.git.count(`status ${WORKTREE}`);
		let release!: () => void;
		host.git.hold = new Promise((resolve) => (release = resolve));

		host.changeFiles(`${WORKTREE}/a.ts`);
		await vi.waitFor(() => expect(host.git.count(`status ${WORKTREE}`)).toBe(before + 1), WAIT);
		for (const name of ["b", "c"]) {
			host.changeFiles(`${WORKTREE}/${name}.ts`);
			await settle(QUIET_MS);
		}
		host.git.files.set(WORKTREE, 7);
		release();

		await vi.waitFor(() => expect(host.at(WORKTREE)?.workingTree?.filesChanged).toBe(7), WAIT);
		await settle(QUIET_MS);
		expect(host.git.count(`status ${WORKTREE}`)).toBe(before + 2);
	});

	it("keeps the last known changes when git status fails, until the branch is another", async () => {
		const host = await boot();
		host.git.files.set(WORKTREE, 2);
		await showWorktree(host);
		const before = host.git.count(`branch ${WORKTREE}`);

		host.git.failStatus = true;
		host.area.refresh(WORKTREE);
		await vi.waitFor(() => expect(host.git.count(`branch ${WORKTREE}`)).toBe(before + 1), WAIT);
		await settle();
		expect(host.at(WORKTREE)).toMatchObject({
			branch: "kilo/fix",
			workingTree: { filesChanged: 2 },
		});

		host.git.branches.set(WORKTREE, "kilo/other");
		host.changeFiles("/app/.git/worktrees/fix/HEAD");
		await vi.waitFor(() => expect(host.at(WORKTREE)?.branch).toBe("kilo/other"), WAIT);
		expect(host.at(WORKTREE)?.workingTree).toBeNull();
	});

	it("reads a background worktree again that could not be read at first", async () => {
		const git = new FakeGit();
		git.failType = WORKTREE;
		const host = await boot({ git });
		await host.show([]);
		await vi.waitFor(() => expect(host.at(WORKTREE)?.kind).toBe("unavailable"), WAIT);

		git.failType = null;
		host.changeFiles("/app/.git/worktrees/fix/HEAD");

		await vi.waitFor(() => expect(host.at(WORKTREE)?.branch).toBe("kilo/fix"), WAIT);
	});

	it("says nothing new about a folder that still isn't a repository", async () => {
		const host = await boot();
		host.git.branches.delete(WORKTREE);
		await host.show([]);
		await vi.waitFor(() => expect(host.at(WORKTREE)?.kind).toBe("missing"), WAIT);
		const before = host.at(WORKTREE);

		host.git.branches.set("/app", "feature");
		host.changeFiles("/app/.git/HEAD");
		await vi.waitFor(() => {
			expect(host.at("/app")?.branch).toBe("feature");
			expect(host.git.count(`type ${WORKTREE}`)).toBe(2);
		}, WAIT);

		expect(host.at(WORKTREE)).toEqual(before);
	});

	it("doesn't ask again about a bare repository when another's branch changes", async () => {
		const host = await boot();
		host.git.bare = WORKTREE;
		await host.show([]);
		await vi.waitFor(() => expect(host.at(WORKTREE)?.kind).toBe("bare"), WAIT);

		host.git.branches.set("/app", "feature");
		host.changeFiles("/app/.git/HEAD");
		await vi.waitFor(() => expect(host.at("/app")?.branch).toBe("feature"), WAIT);

		expect(host.git.count(`type ${WORKTREE}`)).toBe(1);
	});

	it("reads a folder again after a git action in it", async () => {
		const host = await boot();
		await showWorktree(host);

		host.git.files.set(WORKTREE, 9);
		host.area.refresh(WORKTREE);

		await vi.waitFor(() => expect(host.at(WORKTREE)?.workingTree?.filesChanged).toBe(9), WAIT);
	});

	it("catches up on every branch when a window becomes visible again", async () => {
		const host = await boot();
		await showWorktree(host);
		await host.show([WORKTREE], false);

		host.git.branches.set("/app", "while-away");
		await host.show([WORKTREE]);

		await vi.waitFor(() => expect(host.at("/app")?.branch).toBe("while-away"), WAIT);
	});

	it("follows a folder that becomes a repository", async () => {
		const git = new FakeGit();
		git.branches.delete("/app");
		const host = await boot({ sessions: [workSession("local")], git });
		await host.show(["/app"]);
		await vi.waitFor(() => expect(host.at("/app")?.kind).toBe("missing"), WAIT);

		git.branches.set("/app", "main");
		host.changeFiles("/app/.git");

		await vi.waitFor(() => expect(host.at("/app")?.branch).toBe("main"), WAIT);
		expect(host.changes).toEqual([]);
	});

	it("drops a folder once its session is archived, and follows new ones", async () => {
		const host = await boot({ sessions: [workSession("local")] });
		await host.show([]);
		await vi.waitFor(() => expect(host.at("/app")).toBeDefined(), WAIT);

		host.setSessions(SESSIONS);
		await vi.waitFor(() => expect(host.at(WORKTREE)?.branch).toBe("kilo/fix"), WAIT);

		host.setSessions([SESSIONS[0]!, { ...SESSIONS[1]!, archived: true }]);
		await vi.waitFor(() => expect(host.at(WORKTREE)).toBeUndefined(), WAIT);
	});

	it("follows a folder asked for by name, saying so when it can't be read", async () => {
		const host = await boot({ sessions: [] });
		host.git.branches.set("/app/packages/ui", "main");

		await host.repositories.methods.refresh({ directory: "/app/packages/ui" });
		await host.repositories.methods.refresh({ directory: "/outside" });

		await vi.waitFor(() => {
			expect(host.at("/app/packages/ui")?.branch).toBe("main");
			expect(host.at("/outside")?.kind).toBe("unavailable");
		}, WAIT);
	});
});
