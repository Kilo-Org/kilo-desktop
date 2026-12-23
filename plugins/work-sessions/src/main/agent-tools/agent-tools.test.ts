import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { testPlugin } from "@kilo-desktop/kernel/testing";
import { Tool, type ToolCallContext } from "@kilo-desktop/plugin-core/contracts";

import {
	OPEN_WORK_SESSION_TOOL_ID,
	WORK_SESSIONS_PLUGIN_ID,
	type OpenWorkSessionResult,
} from "../../contracts";
import {
	APP_WORKSPACE,
	bootWorkSessions,
	chat,
	FakeCore,
	FakeVcs,
	storageWithWorkspaces,
	type BootOptions,
} from "../test-boot";
import { MAX_OPEN_WORK_SESSIONS_PER_CALLER } from "./index";

let root: string;
let app: string;
let copy: string;
beforeEach(async () => {
	root = await realpath(await mkdtemp(path.join(tmpdir(), "kilo-open-work-session-")));
	app = path.join(root, "app");
	copy = path.join(app, ".kilo", "worktrees", "brave-fox");
	await mkdir(copy, { recursive: true });
	await writeFile(path.join(app, "README.md"), "app");
	await writeFile(path.join(copy, "README.md"), "copy");
	await writeFile(path.join(app, "untracked.md"), "only in the checkout");
	await writeFile(path.join(root, "secret.md"), "outside");
});
afterEach(async () => {
	await rm(root, { recursive: true, force: true });
});

const panesPlugin = testPlugin("test.panes", {
	manifest: {
		contextKeys: [{ id: "ready", scope: "global" }],
		contributes: {
			extensions: {
				"kilo.work-sessions/pane-kind": [
					{ id: "terminal", title: "Terminal", launch: { newSession: true } },
					{ id: "browser", title: "Browser", launch: { newSession: true } },
					{ id: "files", title: "Files", launch: { newSession: true } },
					{ id: "changes", title: "Changes" },
					{
						id: "gated",
						title: "Gated",
						launch: { newSession: true },
						availableWhen: { all: ["test.panes/ready"] },
						unavailableHint: "Sign in first.",
					},
				],
				"kilo.work-sessions/opener": [
					{
						id: "url",
						match: { type: "kilo.work-sessions/url" },
						pane: "test.panes/browser",
					},
					{
						id: "file",
						match: { type: "kilo.work-sessions/file" },
						pane: "test.panes/files",
					},
				],
			},
		},
	},
});

async function boot(options: BootOptions & { readonly vcs?: FakeVcs } = {}) {
	const core = new FakeCore();
	core.chats = [
		chat("ses_caller", { workSessionId: "wses_caller", directory: app }),
		chat("ses_sub", { workSessionId: "wses_caller", directory: app, parentId: "ses_caller" }),
	];
	const booted = await bootWorkSessions({
		core,
		storage: storageWithWorkspaces([
			{ ...APP_WORKSPACE, folders: [{ id: "f", path: app, isPrimary: true, position: 0 }] },
		]),
		plugins: [panesPlugin],
		...options,
	});
	const caller = await vi.waitFor(() => {
		const adopted = booted.byId("wses_caller");
		if (!adopted) throw new Error("The caller's session is not listed yet.");
		return adopted;
	});
	const tool = booted.kernel.kernelSdk.extensions
		.list(Tool)
		.find(
			({ key }) => key === `${WORK_SESSIONS_PLUGIN_ID}/${OPEN_WORK_SESSION_TOOL_ID}`,
		)!.implementation!;
	const run = async (input: unknown, context: Partial<ToolCallContext> = {}) =>
		(await tool.run(tool.input.parse(input), {
			chatId: "ses_caller",
			workSessionId: caller.id,
			workspaceId: "w1",
			callId: "call_1",
			external: false,
			signal: new AbortController().signal,
			...context,
		})) as OpenWorkSessionResult;
	const requested: string[] = [];
	booted.workSessions.on("open-requested", ({ workSessionId }) => requested.push(workSessionId));
	return { ...booted, caller, run, requested };
}

describe("kilo.work-sessions/open_work_session", () => {
	it("creates an empty session in the caller's workspace, without showing it", async () => {
		const { run, byId, caller, requested } = await boot();

		const result = await run({ title: "Scratch" });

		expect(result).toMatchObject({
			title: "Scratch",
			isolation: "local",
			directory: app,
			branch: null,
			panes: [],
			shown: false,
		});
		expect(result.workSessionId).not.toBe(caller.id);
		expect(byId(result.workSessionId)).toMatchObject({
			workspaceId: "w1",
			createdByChatId: "ses_caller",
		});
		expect(requested).toEqual([]);
	});

	it("opens pane kinds, a web page and a file, the first of them active, and shows the session", async () => {
		const { run, panesOf, requested } = await boot();

		const result = await run({
			panes: [
				{ kind: "terminal" },
				{ kind: "test.panes/browser" },
				{ url: "http://localhost:3000" },
				{ file: "README.md" },
			],
			show: true,
		});

		const state = panesOf(result.workSessionId)!;
		expect(state.panes.map(({ kind, object }) => [kind, object?.id])).toEqual([
			["test.panes/terminal", undefined],
			["test.panes/browser", undefined],
			["test.panes/browser", "http://localhost:3000/"],
			["test.panes/files", path.join(app, "README.md")],
		]);
		expect(state.activePaneId).toBe(result.panes[0]!.paneId);
		expect(result.panes.map(({ paneId }) => paneId)).toEqual(state.panes.map(({ id }) => id));
		expect(requested).toEqual([result.workSessionId]);
	});

	it("starts in a new worktree when the workspace is a repository, and opens the worktree's files", async () => {
		const vcs = new FakeVcs();
		const { run, panesOf } = await boot({ vcs });

		const result = await run({ panes: [{ file: path.join(app, "README.md") }] });

		expect(result).toMatchObject({
			isolation: "new-worktree",
			directory: copy,
			branch: "kilo/brave-fox",
		});
		expect(panesOf(result.workSessionId)!.panes[0]!.object?.id).toBe(path.join(copy, "README.md"));
	});

	it("honours an explicit isolation and base branch", async () => {
		const vcs = new FakeVcs();
		const { run } = await boot({ vcs });

		expect(await run({ isolation: "local" })).toMatchObject({ isolation: "local", branch: null });
		await run({ baseBranch: "develop" });

		expect(vcs.log).toEqual([`create ${app} from develop`]);
		await expect(run({ isolation: "local", baseBranch: "develop" })).rejects.toThrow(
			/base branch/i,
		);
	});

	it("runs in the checkout when the repository has no commits to branch from", async () => {
		const vcs = new FakeVcs();
		vcs.branchesResult = { ...vcs.branchesResult!, branches: [] };
		const { run } = await boot({ vcs });

		expect(await run({})).toMatchObject({ isolation: "local" });
	});

	it("refuses panes it can't open before creating anything", async () => {
		const vcs = new FakeVcs();
		const { run, list } = await boot({ vcs });
		await symlink(path.join(root, "secret.md"), path.join(app, "link.md"));

		const refused: [unknown, RegExp][] = [
			[{ kind: "spreadsheet" }, /test\.panes\/terminal/],
			[{ kind: "changes" }, /can't start/i],
			[{ kind: "gated" }, /Sign in first/],
			[{ url: "file:///etc/passwd" }, /http/i],
			[{ url: "javascript:alert(1)" }, /http/i],
			[{ file: "../secret.md" }, /outside/i],
			[{ file: "link.md" }, /outside/i],
			[{ file: "missing.md" }, /not found/i],
			[{ file: ".kilo" }, /not found/i],
		];
		for (const [pane, message] of refused) {
			// Each refusal is checked against the same untouched state.
			await expect(run({ panes: [{ kind: "terminal" }, pane] })).rejects.toThrow(message);
		}

		expect(list()).toHaveLength(1);
		expect(vcs.log).toEqual([]);
	});

	it("refuses a link that leads out of its folder into another workspace's", async () => {
		const other = path.join(root, "other");
		await mkdir(other);
		await writeFile(path.join(other, "notes.md"), "another workspace");
		await symlink(path.join(other, "notes.md"), path.join(app, "link.md"));
		const folder = (folderPath: string) => ({
			id: folderPath,
			path: folderPath,
			isPrimary: true,
			position: 0,
		});
		const { run, list } = await boot({
			storage: storageWithWorkspaces([
				{ ...APP_WORKSPACE, folders: [folder(app)] },
				{ ...APP_WORKSPACE, id: "w2", name: "Other", folders: [folder(other)] },
			]),
		});

		await expect(run({ panes: [{ file: "link.md" }] })).rejects.toThrow(/outside/i);

		expect(list()).toHaveLength(1);
	});

	it("refuses a worktree's link back into the main checkout, and removes the worktree", async () => {
		const vcs = new FakeVcs();
		const { run, list } = await boot({ vcs });
		await symlink(path.join(app, "README.md"), path.join(app, "link.md"));
		await symlink(path.join(app, "README.md"), path.join(copy, "link.md"));

		await expect(run({ panes: [{ file: "link.md" }] })).rejects.toThrow(/outside/i);

		expect(list()).toHaveLength(1);
		expect(vcs.log.at(-1)).toBe(`remove ${copy}`);
	});

	it("removes the session and its worktree when a file is missing from the worktree", async () => {
		const vcs = new FakeVcs();
		const { run, list } = await boot({ vcs });

		await expect(run({ panes: [{ file: "untracked.md" }] })).rejects.toThrow(/worktree/i);

		expect(list()).toHaveLength(1);
		expect(vcs.log.at(-1)).toBe(`remove ${copy}`);
	});

	it("removes the session again when the call was cancelled while its worktree was made", async () => {
		const vcs = new FakeVcs();
		const { run, list } = await boot({ vcs });
		const cancelled = new AbortController();
		const create = vcs.implementation.createCopy;
		Object.assign(vcs.implementation, {
			createCopy: (input: Parameters<typeof create>[0]) => {
				cancelled.abort();
				return create(input);
			},
		});

		// Opening this pane would fail: the cancellation is reported because no pane is tried.
		await expect(
			run({ panes: [{ file: "untracked.md" }] }, { signal: cancelled.signal }),
		).rejects.toThrow(/cancelled/i);

		expect(list()).toHaveLength(1);
		expect(vcs.log.at(-1)).toBe(`remove ${copy}`);
	});

	it("limits a chat's sessions across concurrent calls and restarts, and frees a slot when one is archived", async () => {
		const booted = await boot();
		const settled = await Promise.allSettled(
			Array.from({ length: MAX_OPEN_WORK_SESSIONS_PER_CALLER + 2 }, () => booted.run({})),
		);
		const opened = settled.flatMap((entry) => (entry.status === "fulfilled" ? [entry.value] : []));
		expect(opened).toHaveLength(MAX_OPEN_WORK_SESSIONS_PER_CALLER);

		const restarted = await boot({ storage: booted.storage, createId: () => crypto.randomUUID() });
		await expect(restarted.run({})).rejects.toThrow(/at most/i);

		const [first] = opened;
		await restarted.workSessions.methods.setArchived({ id: first!.workSessionId, archived: true });
		await expect(restarted.run({})).resolves.toMatchObject({ panes: [] });
	});

	it("refuses callers without a chat, subagents and agent-started chats", async () => {
		const { run, workSessions, caller } = await boot();
		const started = await workSessions.methods.createChat({
			id: caller.id,
			startedByChatId: "ses_caller",
		});

		await expect(run({}, { chatId: null, workSessionId: null })).rejects.toThrow(/originating/i);
		await expect(run({}, { chatId: "ses_unknown" })).rejects.toThrow(/not yet available/i);
		await expect(run({}, { chatId: "ses_sub" })).rejects.toThrow(/subagent/i);
		await expect(run({}, { chatId: started.id })).rejects.toThrow(/another agent/i);
	});
});
