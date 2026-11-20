import { access, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import { test } from "../../fixtures/files.js";

const { expect } = test;

test.use({ appIsolationKey: "files" });

test.describe("Files @packaged", () => {
	test("shows git status decorations for a worktree-root workspace", async ({
		appShellPage,
		filesPage,
		filesWorkspace,
	}) => {
		await appShellPage.verifyShellIsLoaded();
		await filesPage.startSessionInWorkspace(filesWorkspace.path, filesWorkspace.name);
		await filesPage.openFilesPane();
		await filesPage.verifyFileHasGitStatus(filesWorkspace.fileName, "modified");
		await filesPage.verifyFileHasGitStatus(filesWorkspace.untrackedFileName, "untracked");
	});

	test("auto-refreshes the tree when files change on disk @smoke", async ({
		appShellPage,
		filesPage,
		filesWorkspace,
	}) => {
		await appShellPage.verifyShellIsLoaded();
		await filesPage.startSessionInWorkspace(filesWorkspace.path, filesWorkspace.name);
		await filesPage.openFilesPane();

		const fileName = "files-plugin-auto-refresh.txt";
		await writeFile(path.join(filesWorkspace.path, fileName), "added by the e2e test\n");
		await filesPage.verifyFileIsExposed(fileName);

		await rm(path.join(filesWorkspace.path, fileName));
		await filesPage.verifyFileIsNotExposed(fileName);
	});

	test("renames a file from the explorer's context menu @smoke", async ({
		appShellPage,
		filesPage,
		filesWorkspace,
	}) => {
		await appShellPage.verifyShellIsLoaded();
		await filesPage.startSessionInWorkspace(filesWorkspace.path, filesWorkspace.name);
		await filesPage.openFilesPane();
		const fileName = "files-plugin-context-menu.txt";
		const renamed = "files-plugin-context-menu-renamed.txt";
		await writeFile(path.join(filesWorkspace.path, fileName), "rename me\n");
		await filesPage.verifyFileIsExposed(fileName);

		await filesPage.openContextMenu(fileName);
		await filesPage.verifyContextMenuOffers([
			"open",
			"reveal-in-file-manager",
			"copy-path",
			"copy-relative-path",
			"rename",
			"delete",
		]);
		await filesPage.chooseContextMenuItem("rename");
		await filesPage.typeNewName(renamed);

		await filesPage.verifyFileIsExposed(renamed);
		await expect
			.poll(
				() =>
					access(path.join(filesWorkspace.path, renamed)).then(
						() => true,
						() => false,
					),
				{
					message: "Main should rename the file on disk",
				},
			)
			.toBe(true);
		await rm(path.join(filesWorkspace.path, renamed));
	});

	test("reloads an open file when it changes on disk", async ({
		appShellPage,
		filesPage,
		filesWorkspace,
	}) => {
		await appShellPage.verifyShellIsLoaded();
		await filesPage.startSessionInWorkspace(filesWorkspace.path, filesWorkspace.name);
		await filesPage.openFilesPane();
		await filesPage.clickFileInTree(filesWorkspace.fileName);

		// Modify the file externally; the watcher, debounce, and refetch are
		// absorbed by the default assertion timeout.
		await writeFile(
			path.join(filesWorkspace.path, filesWorkspace.fileName),
			"auto-reload-marker\n",
		);
		await filesPage.expectEditorToContain(filesWorkspace.fileName, "auto-reload-marker");
	});
});
