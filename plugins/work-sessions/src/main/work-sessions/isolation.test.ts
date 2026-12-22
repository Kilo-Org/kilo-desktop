import { describe, expect, it, vi } from "vitest";

import { KernelError } from "@kilo-desktop/kernel";

import { isOrphanedCopySession } from "../../contracts";
import { bootWorkSessions, chat, FakeCore, FakeVcs, storageWithWorkspaces } from "../test-boot";
import { copyChatLinks } from "./isolation";

const COPY = "/projects/app/.kilo/worktrees/brave-fox";
const eventually = <T>(assertion: () => T) => vi.waitFor(assertion, { timeout: 5_000 });

async function boot(
	options: { vcs?: boolean; storage?: ReturnType<typeof storageWithWorkspaces> } = {},
) {
	const log: string[] = [];
	const core = new FakeCore(log);
	const vcs = new FakeVcs(log);
	const booted = await bootWorkSessions({
		core,
		...(options.vcs === false ? {} : { vcs }),
		...(options.storage ? { storage: options.storage } : {}),
	});
	return { ...booted, core, vcs, log };
}

describe("creating a work session with isolation", () => {
	it("works in the workspace's checkout when local", async () => {
		const { workSessions, log } = await boot();

		const created = await workSessions.methods.create({
			workspaceId: "w1",
			isolation: { kind: "local" },
		});

		expect(created).toMatchObject({ isolation: "local", directory: null, branch: null });
		expect(created.copyCreated).toBeUndefined();
		expect(log).toEqual([]);
	});

	it("creates a copy in the workspace's primary folder, from the chosen base", async () => {
		const { workSessions, log } = await boot();

		const created = await workSessions.methods.create({
			workspaceId: "w1",
			isolation: { kind: "new-copy", baseBranch: "develop" },
		});

		expect(log).toEqual(["create /projects/app from develop"]);
		expect(created).toMatchObject({
			isolation: "new-copy",
			directory: COPY,
			branch: "kilo/brave-fox",
			baseRef: "origin/develop",
			copyCreated: true,
		});
	});

	it("records a renamed copy branch, rewriting its chats' stamps, only for a work session in a copy", async () => {
		const { workSessions, core, byId } = await boot();
		const placed = await workSessions.methods.create({
			workspaceId: "w1",
			isolation: { kind: "new-copy" },
		});
		const local = await workSessions.methods.create({
			workspaceId: "w1",
			isolation: { kind: "local" },
		});
		core.upsert(chat("ses_a", { workSessionId: placed.id, directory: COPY }));
		await eventually(() => expect(byId(placed.id)?.chatIds).toEqual(["ses_a"]));

		await workSessions.methods.setBranch({ id: placed.id, branch: "kilo/fix-login" });

		expect(byId(placed.id)?.branch).toBe("kilo/fix-login");
		await eventually(() => expect(core.branches).toEqual([["ses_a", "kilo/fix-login"]]));
		await expect(
			workSessions.methods.setBranch({ id: local.id, branch: "kilo/x" }),
		).rejects.toMatchObject({ code: "VALIDATION" });
		await expect(
			workSessions.methods.setBranch({ id: "wses_gone", branch: "kilo/x" }),
		).rejects.toMatchObject({ code: "NOT_FOUND" });
	});

	it("uses an existing copy without claiming it", async () => {
		const { workSessions, log } = await boot();

		const created = await workSessions.methods.create({
			workspaceId: "w1",
			isolation: { kind: "existing-copy", directory: "/projects/app/.kilo/worktrees/old" },
		});

		expect(log).toEqual(["resolve /projects/app/.kilo/worktrees/old in /projects/app"]);
		expect(created).toMatchObject({
			isolation: "existing-copy",
			directory: "/projects/app/.kilo/worktrees/old",
			branch: "kilo/old",
		});
		expect(created.copyCreated).toBeUndefined();
	});

	it("creates no work session when the copy can't be made, saying why", async () => {
		const { workSessions, vcs } = await boot();
		vcs.failCreate = true;

		await expect(
			workSessions.methods.create({ workspaceId: "w1", isolation: { kind: "new-copy" } }),
		).rejects.toMatchObject({
			code: "CONFLICT",
			message: "Could not create the copy: worktree add failed",
		});
		await expect(
			workSessions.methods.create({
				workspaceId: "w1",
				isolation: { kind: "existing-copy", directory: "/elsewhere" },
			}),
		).rejects.toMatchObject({ code: "NOT_FOUND" });
		expect(workSessions.getState().workSessions).toEqual([]);
	});

	it("never falls back to the checkout for a copy it can't place", async () => {
		const { workSessions } = await boot({ vcs: false });

		await expect(
			workSessions.methods.create({ workspaceId: "w1", isolation: { kind: "new-copy" } }),
		).rejects.toMatchObject({ code: "UNAVAILABLE" });
		await expect(
			workSessions.methods.create({ isolation: { kind: "new-copy" } }),
		).rejects.toMatchObject({ code: "VALIDATION" });
		await expect(
			workSessions.methods.create({ workspaceId: "w9", isolation: { kind: "new-copy" } }),
		).rejects.toMatchObject({ code: "NOT_FOUND" });
	});

	it("removes the copy it created when the work session can't be saved", async () => {
		const failing = storageWithWorkspaces();
		const kv = failing.kv.bind(failing);
		failing.kv = ((options) =>
			options.namespace === "work-sessions"
				? {
						...kv(options),
						set: () => {
							throw new Error("disk full");
						},
					}
				: kv(options)) as typeof failing.kv;
		const { workSessions, log } = await boot({ storage: failing });

		await expect(
			workSessions.methods.create({ workspaceId: "w1", isolation: { kind: "new-copy" } }),
		).rejects.toMatchObject({ code: "INTERNAL", message: expect.stringContaining("disk full") });
		expect(log).toEqual(["create /projects/app from default", `remove ${COPY}`]);
	});

	it("keeps an isolated work session's place whatever its chats report", async () => {
		const { workSessions, core, byId } = await boot();
		const { id } = await workSessions.methods.create({
			workspaceId: "w1",
			isolation: { kind: "new-copy" },
		});

		core.upsert(
			chat("ses_a", { workSessionId: id, directory: "/projects/app", worktreeBranch: null }),
		);

		await eventually(() => expect(byId(id)?.chatIds).toEqual(["ses_a"]));
		expect(byId(id)).toMatchObject({ directory: COPY, branch: "kilo/brave-fox" });
	});

	it("creates its chats in the copy, on the copy's branch", async () => {
		const { workSessions, core } = await boot();
		const { id } = await workSessions.methods.create({
			workspaceId: "w1",
			isolation: { kind: "new-copy" },
		});

		await workSessions.methods.createChat({ id });

		expect(core.created[0]).toMatchObject({
			directory: COPY,
			worktreeBranch: "kilo/brave-fox",
			workspaceFolders: [
				{ path: "/projects/lib", isPrimary: false },
				{ path: COPY, isPrimary: true },
			],
		});
	});
});

describe("isolation options", () => {
	it("lists the workspace's branches and other copies", async () => {
		const { workSessions } = await boot();

		await expect(workSessions.methods.isolationOptions({ workspaceId: "w1" })).resolves.toEqual({
			directory: "/projects/app",
			currentBranch: "main",
			defaultBranch: "main",
			branches: [
				{ name: "main", kind: "local", ref: "refs/heads/main", upstream: null },
				{
					name: "origin/feature",
					kind: "remote",
					ref: "refs/remotes/origin/feature",
					upstream: null,
				},
			],
			recentBranches: ["main"],
			copies: [{ directory: "/projects/app/.kilo/worktrees/old", name: "old", branch: "kilo/old" }],
		});
	});

	it("offers nothing without version control, a repository or the workspace", async () => {
		const withoutVcs = await boot({ vcs: false });
		const { workSessions, vcs } = await boot();
		vcs.branchesResult = null;

		await expect(
			withoutVcs.workSessions.methods.isolationOptions({ workspaceId: "w1" }),
		).resolves.toBeNull();
		await expect(workSessions.methods.isolationOptions({ workspaceId: "w1" })).resolves.toBeNull();
		await expect(workSessions.methods.isolationOptions({ workspaceId: "w9" })).resolves.toBeNull();
	});
});

describe("removing a work session's copy", () => {
	async function copySession() {
		const booted = await boot();
		const { id } = await booted.workSessions.methods.create({
			workspaceId: "w1",
			isolation: { kind: "new-copy" },
		});
		booted.core.upsert(chat("ses_a", { workSessionId: id, directory: COPY }));
		await eventually(() => expect(booted.byId(id)?.chatIds).toEqual(["ses_a"]));
		booted.log.length = 0;
		return { ...booted, id };
	}

	it("deletes the chats, releases the Kilo instance, then removes the copy", async () => {
		const { workSessions, log, id } = await copySession();

		await expect(workSessions.methods.remove({ id, removeCopy: true })).resolves.toEqual({
			deleted: true,
			copyRemoved: true,
		});

		expect(log).toEqual(["delete chat ses_a", `dispose ${COPY}`, `remove ${COPY}`]);
	});

	it("keeps the copy unless asked", async () => {
		const { workSessions, log, id, core } = await copySession();

		await expect(workSessions.methods.remove({ id })).resolves.toEqual({ deleted: true });

		await eventually(() => expect(core.deleted).toEqual(["ses_a"]));
		expect(log).toEqual(["delete chat ses_a"]);
	});

	it("keeps a copy another work session still works in", async () => {
		const { workSessions, log } = await boot();
		const isolation = {
			kind: "existing-copy" as const,
			directory: "/projects/app/.kilo/worktrees/old",
		};
		const first = await workSessions.methods.create({ workspaceId: "w1", isolation });
		const second = await workSessions.methods.create({ workspaceId: "w1", isolation });
		log.length = 0;

		expect(isOrphanedCopySession(workSessions.getState().workSessions, first.id)).toBe(false);
		await expect(workSessions.methods.remove({ id: first.id, removeCopy: true })).resolves.toEqual({
			deleted: true,
		});
		expect(log).toEqual([]);
		expect(isOrphanedCopySession(workSessions.getState().workSessions, second.id)).toBe(true);
	});

	it("still removes the copy when the instance can't be released, and reports a failed removal", async () => {
		const { workSessions, core, vcs, log, id } = await copySession();
		core.failDispose = true;
		vcs.failRemove = true;

		await expect(workSessions.methods.remove({ id, removeCopy: true })).resolves.toEqual({
			deleted: true,
			copyRemoved: false,
			copyError: "worktree is locked",
		});
		expect(log).toEqual(["delete chat ses_a", `dispose ${COPY}`, `remove ${COPY}`]);
		expect(workSessions.getState().workSessions).toEqual([]);
	});
});

describe("a work session's copy whose folder is gone", () => {
	async function copySession() {
		const booted = await boot();
		const { id } = await booted.workSessions.methods.create({
			workspaceId: "w1",
			isolation: { kind: "new-copy" },
		});
		booted.core.upsert(chat("ses_a", { workSessionId: id, directory: COPY }));
		await eventually(() => expect(booted.vcs.links).toHaveLength(1));
		booted.log.length = 0;
		booted.vcs.links.length = 0;
		booted.vcs.restore = { restored: true };
		return { ...booted, id };
	}
	const RESTORED = [`restore ${COPY} on kilo/brave-fox`, `dispose ${COPY}`];

	it("is recreated once for callers that overlap, releasing the Kilo instance that missed it", async () => {
		const { workSessions, vcs, log, id } = await copySession();

		const restores = [1, 2].map(() => workSessions.methods.restoreCopy({ id }));

		await expect(Promise.all(restores)).resolves.toEqual([{ restored: true }, { restored: true }]);
		expect(log).toEqual(RESTORED);
		await eventually(() =>
			expect(vcs.links).toEqual([{ directory: COPY, chatId: "ses_a", baseRef: "origin/main" }]),
		);
	});

	it("counts as activity of every work session that waited for it, and links them all again", async () => {
		const { workSessions, core, vcs, id, byId } = await copySession();
		vcs.copyList = [
			...vcs.copyList,
			{ path: COPY, name: "brave-fox", branch: "kilo/brave-fox", isMain: false },
		];
		const join = () =>
			workSessions.methods.create({
				workspaceId: "w1",
				isolation: { kind: "existing-copy", directory: COPY },
			});
		const waiting = await join();
		const bystander = await join();
		core.upsert(chat("ses_b", { workSessionId: bystander.id, directory: COPY }));
		await eventually(() => expect(byId(bystander.id)?.chatIds).toEqual(["ses_b"]));
		vcs.links.length = 0;
		const before = [id, waiting.id, bystander.id].map((each) => byId(each)!.updatedAt);

		await Promise.all(
			[id, waiting.id].map((each) => workSessions.methods.restoreCopy({ id: each })),
		);

		const after = [id, waiting.id, bystander.id].map((each) => byId(each)!.updatedAt);
		expect(after.map((time, index) => time > before[index]!)).toEqual([true, true, false]);
		await eventually(() =>
			expect(vcs.links.map(({ chatId }) => chatId).sort()).toEqual(["ses_a", "ses_b"]),
		);
	});

	it("is removed after a restore under way, which starts no chat for the deleted work session", async () => {
		const { workSessions, vcs, log, id } = await copySession();
		let finish = () => {};
		vcs.restoring = new Promise((resolve) => {
			finish = resolve;
		});
		const creating = workSessions.methods.createChat({ id });
		const refused = expect(creating).rejects.toMatchObject({ code: "NOT_FOUND" });
		const removing = workSessions.methods.remove({ id, removeCopy: true });
		await eventually(() => expect(log).toContain("delete chat ses_a"));
		expect(log).not.toContain(`remove ${COPY}`);

		finish();

		await expect(removing).resolves.toEqual({ deleted: true, copyRemoved: true });
		await refused;
		expect(log.indexOf(`remove ${COPY}`)).toBeGreaterThan(log.indexOf(RESTORED[0]!));
		expect(log.filter((entry) => entry.startsWith("restore"))).toHaveLength(1);
	});

	it("is recreated before a chat starts in it", async () => {
		const { workSessions, log, id } = await copySession();

		await workSessions.methods.createChat({ id });

		expect(log.slice(0, 2)).toEqual(RESTORED);
	});

	it("reports why it can't be recreated, and tries again the next time", async () => {
		const { workSessions, vcs, log, id } = await copySession();
		vcs.restore = new KernelError("BUSINESS", "already checked out");
		await expect(workSessions.methods.restoreCopy({ id })).rejects.toMatchObject({
			message: "already checked out",
		});
		expect(log).toEqual([]);

		vcs.restore = { restored: true };
		await expect(workSessions.methods.restoreCopy({ id })).resolves.toEqual({ restored: true });
	});

	it("leaves a copy that is there, and a work session without one, alone", async () => {
		const { workSessions, vcs, log, id, byId } = await copySession();
		vcs.restore = { restored: false };
		const before = byId(id);
		const local = await workSessions.methods.create({
			workspaceId: "w1",
			isolation: { kind: "local" },
		});

		await expect(workSessions.methods.restoreCopy({ id })).resolves.toEqual({ restored: false });
		await expect(workSessions.methods.restoreCopy({ id: local.id })).resolves.toEqual({
			restored: false,
		});
		expect(byId(id)).toEqual(before);
		expect(log).toEqual([]);
	});
});

describe("VS Code Agent Manager links", () => {
	it("links a copy work session's first chat, with the copy's base", async () => {
		const { workSessions, core, vcs, byId } = await boot();
		const { id } = await workSessions.methods.create({
			workspaceId: "w1",
			isolation: { kind: "new-copy" },
		});

		core.upsert(chat("ses_a", { workSessionId: id, directory: COPY }));
		core.upsert(chat("ses_b", { workSessionId: id, directory: COPY }));

		await eventually(() => expect(byId(id)?.chatIds).toEqual(["ses_a", "ses_b"]));
		expect(vcs.links).toEqual([{ directory: COPY, chatId: "ses_a", baseRef: "origin/main" }]);
	});

	it("backfills one chat per copy on the first full read", async () => {
		const core = new FakeCore();
		core.chats = [
			chat("ses_old", { directory: "/wt/a", worktreeBranch: "kilo/a", updatedAt: 1 }),
			chat("ses_new", { directory: "/wt/a", worktreeBranch: "kilo/a", updatedAt: 2 }),
			chat("ses_plain", { directory: "/projects/app" }),
		];
		const vcs = new FakeVcs();
		const booted = await bootWorkSessions({ core, vcs });

		await eventually(() => expect(vcs.links).toEqual([{ directory: "/wt/a", chatId: "ses_new" }]));
		core.setReady(false);
		core.setReady(true);
		core.upsert(chat("ses_other", { directory: "/wt/c", worktreeBranch: "kilo/c", updatedAt: 3 }));
		await eventually(() =>
			expect(booted.list().some((session) => session.directory === "/wt/c")).toBe(true),
		);
		expect(vcs.links).toHaveLength(1);
	});

	it("prefers a live chat over an archived one", () => {
		expect(
			copyChatLinks([
				chat("ses_live", { directory: "/wt/a", worktreeBranch: "kilo/a", updatedAt: 1 }),
				chat("ses_gone", {
					directory: "/wt/a",
					worktreeBranch: "kilo/a",
					updatedAt: 9,
					archivedAt: 9,
				}),
				chat("ses_child", { directory: "/wt/b", worktreeBranch: "kilo/b", parentId: "ses_live" }),
			]),
		).toEqual([{ directory: "/wt/a", chatId: "ses_live" }]);
	});
});
