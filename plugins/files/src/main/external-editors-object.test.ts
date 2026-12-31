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

	it("opens nothing when the path is refused, or without kilo.work-sessions' files", async () => {
		for (const [options, refusal] of [
			[{ denyFolders: true }, { code: "VALIDATION" }],
			[{ withoutWorkSessions: true }, { code: "UNAVAILABLE" }],
		] as const) {
			const { externalEditors, workspace, editorLauncher } = await boot(options);

			await expect(
				externalEditors.methods.open({
					workspaceDirectory: workspace,
					relativePath: "hello.txt",
					editor: "vscode",
				}),
			).rejects.toMatchObject(refusal);
			expect(editorLauncher.open).not.toHaveBeenCalled();
		}
	});
});
