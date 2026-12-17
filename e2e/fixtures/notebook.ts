import { execFileSync } from "node:child_process";
import { mkdtemp, realpath, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { ChatComposerPage } from "../pages/chat/chat-composer-page.js";
import { NotebookPage, type NotebookWorkspace } from "../pages/notebook/notebook-page.js";
import { notebookData } from "../testdata/notebook/notebook.js";
import { removePathAfterAppStops, test as shellTest } from "./shell.js";

const VALID_NOTEBOOK = JSON.stringify({
	cells: [
		{
			cell_type: "code",
			execution_count: null,
			id: "notebook-e2e-cell",
			metadata: {},
			outputs: [],
			source: ["print('notebook e2e')\n"],
		},
	],
	metadata: {},
	nbformat: 4,
	nbformat_minor: 5,
});

function execGit(cwd: string, args: string[]): void {
	execFileSync("git", args, { cwd, stdio: "pipe" });
}

/**
 * A workspace with a valid notebook and a plain file the opener must leave
 * alone, plus any `extraFiles` an environment case seeds.
 */
export async function createNotebookWorkspace(
	extraFiles: readonly string[] = [],
): Promise<NotebookWorkspace> {
	// kilo.work-sessions stores folders by their realpath (macOS temp dirs are
	// /var → /private/var symlinks), and watches those.
	const workspacePath = await realpath(
		await mkdtemp(path.join(os.tmpdir(), notebookData.workspace.namePrefix)),
	);
	removePathAfterAppStops(workspacePath);
	await writeFile(path.join(workspacePath, notebookData.workspace.fileName), VALID_NOTEBOOK);
	await writeFile(path.join(workspacePath, notebookData.workspace.plainFileName), "notes\n");
	for (const file of extraFiles) await writeFile(path.join(workspacePath, file), "");
	// A worktree root so the Files pane and its watcher behave as in use. Identity
	// is repo-local and signing is disabled to stay deterministic anywhere.
	execGit(workspacePath, ["init", "-b", "main"]);
	execGit(workspacePath, ["config", "user.email", "notebook-e2e@example.com"]);
	execGit(workspacePath, ["config", "user.name", "Notebook E2E"]);
	execGit(workspacePath, ["add", "."]);
	execGit(workspacePath, ["-c", "commit.gpgsign=false", "commit", "-m", "notebook fixture"]);
	return {
		path: workspacePath,
		name: path.basename(workspacePath),
		fileName: notebookData.workspace.fileName,
	};
}

export const test = shellTest.extend<{
	notebookPage: NotebookPage;
	notebookWorkspace: NotebookWorkspace;
	chatComposerPage: ChatComposerPage;
}>({
	appIsolationKey: "notebook",
	notebookPage: async ({ electronApp }, use) => use(new NotebookPage(electronApp)),
	// oxlint-disable-next-line no-empty-pattern -- Playwright requires `{}` destructuring
	notebookWorkspace: async ({}, use) => use(await createNotebookWorkspace()),
	// oxlint-disable-next-line no-empty-pattern -- Playwright requires `{}` destructuring
	chatComposerPage: async ({}, use) => use(new ChatComposerPage()),
});

export const { expect } = test;
