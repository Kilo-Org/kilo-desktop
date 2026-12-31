import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { KernelTrash } from "@kilo-desktop/kernel";

import { Files, type VcsFileChange, type VcsImplementation, type VcsStatus } from "../../contracts";
import { APP_WORKSPACE, bootWorkSessions, FakeVcs, storageWithWorkspaces } from "../test-boot";

const cleanups: (() => Promise<unknown>)[] = [];

afterEach(async () => {
	for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
});

const status = (files: readonly VcsFileChange[]): VcsStatus => ({
	exists: true,
	workingDirectory: { files },
	doConflictedFilesExist: false,
});

/** kilo.work-sessions over workspace folders on disk (`hello.txt`, `src/a.ts`; `docs/guide.md`), with a `vcs` when a status is scripted. */
async function boot(options: { readonly vcsStatus?: VcsImplementation["status"] } = {}) {
	const root = await realpath(await mkdtemp(path.join(tmpdir(), "kilo-files-")));
	cleanups.push(() => rm(root, { recursive: true, force: true }));
	const workspace = path.join(root, "workspace");
	await mkdir(path.join(workspace, "src"), { recursive: true });
	const docs = path.join(root, "docs");
	await mkdir(docs);
	await writeFile(path.join(docs, "guide.md"), "# Guide");
	await writeFile(path.join(workspace, "hello.txt"), "hello");
	await writeFile(path.join(workspace, "src", "a.ts"), "export {};");
	const vcs = new FakeVcs();
	if (options.vcsStatus) Object.assign(vcs.implementation, { status: options.vcsStatus });
	const { kernel, get } = await bootWorkSessions({
		storage: storageWithWorkspaces([
			{
				...APP_WORKSPACE,
				folders: [
					{ id: "f1", path: workspace, isPrimary: true, position: 0 },
					{ id: "f2", path: docs, isPrimary: false, position: 1 },
				],
			},
		]),
		...(options.vcsStatus ? { vcs } : {}),
	});
	cleanups.push(() => kernel.stop());
	return { kernel, root, workspace, docs, files: get.get(Files)! };
}

describe("kilo.work-sessions/files in main", () => {
	it("lists and reads files in a workspace folder, validating input", async () => {
		const { files, workspace } = await boot();

		await expect(files.methods.list({ workspaceDirectory: workspace })).resolves.toEqual({
			paths: ["hello.txt", "src/", "src/a.ts"],
			truncated: false,
		});
		await expect(
			files.methods.read({ workspaceDirectory: workspace, relativePath: "hello.txt" }),
		).resolves.toMatchObject({ kind: "text", contents: "hello" });
		await expect(
			files.methods.existingPaths({
				workspaceDirectory: workspace,
				relativePaths: ["hello.txt", "missing.txt", "src"],
			}),
		).resolves.toEqual({ paths: ["hello.txt"] });
		await expect(
			files.methods.resolveFileLink({ workspaceDirectory: workspace, relativePath: "a.ts" }),
		).resolves.toMatchObject({ kind: "matches", paths: ["src/a.ts"] });
		await expect(
			files.methods.read({ workspaceDirectory: workspace, relativePath: "" }),
		).rejects.toMatchObject({ code: "VALIDATION" });
	});

	it("refuses folders outside the workspaces", async () => {
		const { files, root } = await boot();
		await expect(files.methods.list({ workspaceDirectory: root })).rejects.toMatchObject({
			code: "VALIDATION",
			message: "Workspace directory is not registered.",
		});
	});

	it("saves over the revision read and reports conflicts", async () => {
		const { files, workspace } = await boot();
		const read = await files.methods.read({
			workspaceDirectory: workspace,
			relativePath: "hello.txt",
		});
		if (read.kind !== "text" || !read.revision) throw new Error("Expected a text read");

		const saved = await files.methods.write({
			workspaceDirectory: workspace,
			relativePath: "hello.txt",
			contents: "changed",
			expectedRevision: read.revision,
		});
		expect(saved.status).toBe("saved");
		await expect(
			files.methods.write({
				workspaceDirectory: workspace,
				relativePath: "hello.txt",
				contents: "again",
				expectedRevision: read.revision,
			}),
		).resolves.toMatchObject({ status: "conflict" });
	});

	it("creates a file without overwriting one", async () => {
		const { files, workspace } = await boot();

		await expect(
			files.methods.create({
				workspaceDirectory: workspace,
				relativePath: "hello.txt",
				contents: "new",
			}),
		).resolves.toEqual({ relativePath: "hello 2.txt" });
	});

	it("resolves files and folders, but nothing outside the folder or at a malformed path", async () => {
		const { files, root, workspace, docs } = await boot();
		const resolve = (workspaceDirectory: string, relativePath: string) =>
			files.methods.resolve({ workspaceDirectory, relativePath });
		await writeFile(path.join(root, "outside.txt"), "outside");
		await symlink(root, path.join(workspace, "up"), "junction");
		await symlink(docs, path.join(workspace, "docs-link"), "junction");

		await expect(resolve(workspace, "src")).resolves.toEqual({ path: path.join(workspace, "src") });
		await expect(resolve(docs, "guide.md")).resolves.toEqual({ path: path.join(docs, "guide.md") });
		for (const relativePath of [
			"../outside.txt",
			"../docs/guide.md",
			"up/outside.txt",
			"docs-link/guide.md",
			path.join(workspace, "hello.txt"),
			"/hello.txt",
			"src/../hello.txt",
			"src/",
			"hello.txt/child",
		]) {
			await expect(resolve(workspace, relativePath), relativePath).rejects.toMatchObject({
				code: "VALIDATION",
			});
		}
		await expect(resolve(workspace, "missing.txt")).rejects.toMatchObject({ code: "NOT_FOUND" });
		await expect(resolve(path.join(root, "gone"), "a.txt")).rejects.toMatchObject({
			code: "NOT_FOUND",
		});
	});

	it("renames a file, and moves one to the trash through the kernel", async () => {
		const { kernel, files, workspace } = await boot();
		const trashed: string[] = [];

		await expect(
			files.methods.trash({ workspaceDirectory: workspace, relativePath: "hello.txt" }),
		).rejects.toMatchObject({ code: "UNAVAILABLE" });
		kernel.kernelSdk.domainObjects.provide(KernelTrash, () => ({
			initialState: {},
			methods: { moveToTrash: ({ path: target }) => void trashed.push(target) },
		}));

		await expect(
			files.methods.rename({
				workspaceDirectory: workspace,
				relativePath: "src/a.ts",
				newName: "b.ts",
			}),
		).resolves.toEqual({ relativePath: "src/b.ts" });
		await files.methods.trash({ workspaceDirectory: workspace, relativePath: "hello.txt" });
		expect(trashed).toEqual([path.join(workspace, "hello.txt")]);
	});
});

describe("version control status through kilo.work-sessions/vcs", () => {
	const KIND_CASES = [
		["New", "added"],
		["Modified", "modified"],
		["Deleted", "deleted"],
		["Copied", "added"],
		["Renamed", "renamed"],
		["Untracked", "untracked"],
		["Conflicted", "modified"],
	] as const;

	it.each(KIND_CASES)("maps a %s file to %s", async (kind, expected) => {
		const { files, workspace } = await boot({
			vcsStatus: async () => status([{ path: "hello.txt", status: { kind } }]),
		});
		await mkdir(path.join(workspace, ".git"));

		await expect(files.methods.vcsStatus({ workspaceDirectory: workspace })).resolves.toEqual({
			entries: [{ path: "hello.txt", status: expected }],
		});
	});

	it("asks the provider about the folder only when it is a worktree root", async () => {
		const vcsStatus = vi.fn(async () => status([{ path: "hello.txt", status: { kind: "New" } }]));
		const { files, workspace } = await boot({ vcsStatus });

		await expect(files.methods.vcsStatus({ workspaceDirectory: workspace })).resolves.toBeNull();
		expect(vcsStatus).not.toHaveBeenCalled();

		await writeFile(path.join(workspace, ".git"), "gitdir: ../elsewhere\n");
		await expect(files.methods.vcsStatus({ workspaceDirectory: workspace })).resolves.toEqual({
			entries: [{ path: "hello.txt", status: "added" }],
		});
		expect(vcsStatus).toHaveBeenCalledWith(workspace);
	});

	it("skips unknown kinds, and degrades to null without a provider, a repository or on failure", async () => {
		const unknown = await boot({
			vcsStatus: async () =>
				status([
					{ path: "hello.txt", status: { kind: "Modified" } },
					{ path: "odd.txt", status: { kind: "TypeChanged" as never } },
				]),
		});
		await mkdir(path.join(unknown.workspace, ".git"));
		await expect(
			unknown.files.methods.vcsStatus({ workspaceDirectory: unknown.workspace }),
		).resolves.toEqual({ entries: [{ path: "hello.txt", status: "modified" }] });

		for (const vcsStatus of [
			undefined,
			async () => null,
			async () => {
				throw new Error("git binary missing");
			},
		]) {
			const { files, workspace } = await boot(vcsStatus ? { vcsStatus } : {});
			await mkdir(path.join(workspace, ".git"));
			await expect(files.methods.vcsStatus({ workspaceDirectory: workspace })).resolves.toBeNull();
		}
	});
});
