import { symlink, writeFile } from "node:fs/promises";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { bootFilesMain as boot, stopFilesMains } from "./test-boot";

afterEach(stopFilesMains);

describe("kilo.files/external-editors in main", () => {
	it("lists the installed editors and opens a file or folder of a workspace folder in one", async () => {
		const { externalEditors, workspace, editorLauncher } = await boot();
		const open = (relativePath: string) =>
			externalEditors.methods.open({
				workspaceDirectory: workspace,
				relativePath,
				editor: "vscode",
			});

		await expect(externalEditors.methods.list(undefined)).resolves.toEqual({
			editors: ["cursor", "vscode"],
		});
		await expect(open("hello.txt")).resolves.toEqual({ opened: true });
		expect(editorLauncher.open).toHaveBeenLastCalledWith(
			"vscode",
			path.join(workspace, "hello.txt"),
		);
		await open("src");
		expect(editorLauncher.open).toHaveBeenLastCalledWith("vscode", path.join(workspace, "src"));
	});

	it("opens nothing outside the folder or at a malformed path, not even through a symlink into another workspace folder", async () => {
		const { externalEditors, root, workspace, docs, editorLauncher } = await boot();
		const open = (workspaceDirectory: string, relativePath: string) =>
			externalEditors.methods.open({ workspaceDirectory, relativePath, editor: "vscode" });
		await writeFile(path.join(root, "outside.txt"), "outside");
		await symlink(root, path.join(workspace, "up"), "junction");
		await symlink(docs, path.join(workspace, "docs-link"), "junction");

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
			await expect(open(workspace, relativePath)).rejects.toMatchObject({ code: "VALIDATION" });
		}
		await expect(open(root, "outside.txt")).rejects.toMatchObject({
			code: "VALIDATION",
			message: "Workspace directory is not registered.",
		});
		await expect(open(path.join(root, "gone"), "a.txt")).rejects.toMatchObject({
			code: "NOT_FOUND",
		});
		await expect(open(workspace, "missing.txt")).rejects.toMatchObject({ code: "NOT_FOUND" });
		expect(editorLauncher.open).not.toHaveBeenCalled();
	});

	it("refuses to open anything without kilo.work-sessions' workspaces", async () => {
		const { externalEditors, workspace } = await boot({ withoutWorkspaces: true });

		await expect(
			externalEditors.methods.open({
				workspaceDirectory: workspace,
				relativePath: "hello.txt",
				editor: "vscode",
			}),
		).rejects.toMatchObject({ code: "UNAVAILABLE", message: "Workspaces are unavailable." });
	});
});
