import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { KernelError } from "@kilo-desktop/kernel";

import {
	APP_WORKSPACE,
	bootWorkSessions,
	FakeVcs,
	panesPlugin,
	storageWithWorkspaces,
	type BootOptions,
} from "../test-boot";

let root: string;
let app: string;
let docs: string;
let copy: string;
beforeEach(async () => {
	root = await realpath(await mkdtemp(path.join(tmpdir(), "kilo-new-session-panes-")));
	app = path.join(root, "app");
	docs = path.join(root, "docs");
	copy = path.join(app, ".kilo", "worktrees", "brave-fox");
	await mkdir(copy, { recursive: true });
	await mkdir(docs);
	await writeFile(path.join(app, "README.md"), "app");
	await writeFile(path.join(copy, "README.md"), "copy");
	await writeFile(path.join(app, "untracked.md"), "only in the checkout");
	await writeFile(path.join(docs, "guide.md"), "docs");
	await writeFile(path.join(root, "secret.md"), "outside");
});
afterEach(async () => {
	await rm(root, { recursive: true, force: true });
});

async function boot(options: BootOptions = {}) {
	const booted = await bootWorkSessions({
		storage: storageWithWorkspaces([
			{
				...APP_WORKSPACE,
				folders: [
					{ id: "f1", path: app, isPrimary: true, position: 0 },
					{ id: "f2", path: docs, isPrimary: false, position: 1 },
				],
			},
		]),
		plugins: [panesPlugin],
		...options,
	});
	const announced: string[] = [];
	booted.workSessions.on("created", ({ workSession }) => announced.push(workSession.id));
	return { ...booted, announced };
}

describe("creating a work session with panes", () => {
	it("opens them in order, the first active, with no chat asking", async () => {
		const { workSessions, panesOf } = await boot();

		const created = await workSessions.methods.create({
			workspaceId: "w1",
			panes: [
				{ kind: "test.panes/terminal" },
				{ url: "http://localhost:3000" },
				{ file: { path: "README.md" } },
				{ file: { folder: docs, path: "guide.md" } },
			],
		});

		const { panes, activePaneId } = panesOf(created.id)!;
		expect(panes.map(({ kind, object }) => [kind, object?.id])).toEqual([
			["test.panes/terminal", undefined],
			["test.panes/browser", "http://localhost:3000/"],
			["test.panes/files", path.join(app, "README.md")],
			["test.panes/files", path.join(docs, "guide.md")],
		]);
		expect(activePaneId).toBe(panes[0]!.id);
		expect(created.createdByChatId).toBeUndefined();
	});

	it("opens the worktree's own copy of a file", async () => {
		const { workSessions, panesOf } = await boot({ vcs: new FakeVcs() });

		const created = await workSessions.methods.create({
			workspaceId: "w1",
			isolation: { kind: "new-copy" },
			panes: [{ file: { path: "README.md" } }],
		});

		expect(panesOf(created.id)!.panes[0]!.object?.id).toBe(path.join(copy, "README.md"));
	});

	it("refuses a pane it can't open before making a worktree or a session", async () => {
		const vcs = new FakeVcs();
		const { workSessions, list, announced } = await boot({ vcs });
		const refused = [
			[{ kind: "test.panes/spreadsheet" }, /There is no/],
			[{ kind: "test.panes/changes" }, /can't start/],
			[{ kind: "test.panes/gated" }, /Sign in first/],
			[{ url: "file:///etc/passwd" }, /HTTP/],
			[{ file: { folder: root, path: "secret.md" } }, /isn't a folder of the workspace/],
		] as const;

		for (const [pane, message] of refused) {
			await expect(
				workSessions.methods.create({
					workspaceId: "w1",
					isolation: { kind: "new-copy" },
					panes: [pane],
				}),
			).rejects.toThrow(message);
		}
		await expect(
			workSessions.methods.create({
				workspaceId: "w1",
				panes: [{ file: { path: "../secret.md" } }],
			}),
		).rejects.toThrow(/outside/);

		expect(vcs.log).toEqual([]);
		expect(list()).toEqual([]);
		expect(announced).toEqual([]);
	});

	it("refuses another workspace's folder for a session without a workspace", async () => {
		const { workSessions, list, announced } = await boot();

		await expect(
			workSessions.methods.create({
				workspaceId: null,
				panes: [{ file: { folder: docs, path: "guide.md" } }],
			}),
		).rejects.toMatchObject({ code: "VALIDATION" });

		expect(list()).toEqual([]);
		expect(announced).toEqual([]);
	});

	it("removes the worktree, and never announces a session, when it lacks a file", async () => {
		const vcs = new FakeVcs();
		const { workSessions, list, announced } = await boot({ vcs });

		await expect(
			workSessions.methods.create({
				workspaceId: "w1",
				isolation: { kind: "new-copy" },
				panes: [{ file: { path: "untracked.md" } }],
			}),
		).rejects.toMatchObject({ code: "NOT_FOUND", message: expect.stringContaining("worktree") });

		expect(vcs.log.at(-1)).toBe(`remove ${copy}`);
		expect(list()).toEqual([]);
		expect(announced).toEqual([]);
	});

	it("removes the session, its panes and its worktree when a pane fails to open", async () => {
		const vcs = new FakeVcs();
		let opened = 0;
		const { workSessions, list, panes } = await boot({
			vcs,
			createPaneId: () => {
				opened += 1;
				if (opened > 1) throw new Error("storage full");
				return "pane_1";
			},
		});

		await expect(
			workSessions.methods.create({
				workspaceId: "w1",
				isolation: { kind: "new-copy" },
				panes: [{ kind: "test.panes/terminal" }, { kind: "test.panes/browser" }],
			}),
		).rejects.toThrow();

		expect(list()).toEqual([]);
		expect(panes.getState().byWorkSession).toEqual({});
		expect(vcs.log.at(-1)).toBe(`remove ${copy}`);
	});

	it("reports why a pane failed even when its worktree can't be removed", async () => {
		const { workSessions } = await boot({
			createPaneId: () => {
				throw new KernelError("CONFLICT", "pane refused");
			},
			vcs: Object.assign(new FakeVcs(), { failRemove: true }),
		});

		await expect(
			workSessions.methods.create({
				workspaceId: "w1",
				isolation: { kind: "new-copy" },
				panes: [{ kind: "test.panes/terminal" }],
			}),
		).rejects.toMatchObject({ code: "CONFLICT", message: "pane refused" });
	});
});
