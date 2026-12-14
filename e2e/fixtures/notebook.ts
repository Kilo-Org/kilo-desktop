import { execFileSync } from "node:child_process";
import { mkdtemp, realpath, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { NotebookPage, type NotebookWorkspace } from "../pages/notebook/notebook-page.js";
import { SIGNED_OUT_LAUNCH_ENV } from "../testdata/account.js";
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

/** A workspace with a valid notebook and a plain file the opener must leave alone. */
async function createNotebookWorkspace(): Promise<NotebookWorkspace> {
	// kilo.work-sessions stores folders by their realpath (macOS temp dirs are
	// /var → /private/var symlinks), and watches those.
	const workspacePath = await realpath(
		await mkdtemp(path.join(os.tmpdir(), notebookData.workspace.namePrefix)),
	);
	removePathAfterAppStops(workspacePath);
	await writeFile(path.join(workspacePath, notebookData.workspace.fileName), VALID_NOTEBOOK);
	await writeFile(path.join(workspacePath, notebookData.workspace.plainFileName), "notes\n");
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
}>({
	appIsolationKey: "notebook",
	notebookPage: async ({ electronApp }, use) => use(new NotebookPage(electronApp)),
	// oxlint-disable-next-line no-empty-pattern -- Playwright requires `{}` destructuring
	notebookWorkspace: async ({}, use) => use(await createNotebookWorkspace()),
});

export const { expect } = test;

/**
 * The same notebook app, launched signed out, so pages behind kilo.core's
 * account show their sign-in card. Kept in a fixture rather than a `test.use`
 * so the shared notebook worker reappears for the other notebook specs.
 */
export const signedOutTest = test.extend({
	appIsolationKey: "notebook-signed-out-settings",
	appLaunchEnv: [{ ...SIGNED_OUT_LAUNCH_ENV }, { scope: "worker" }],
});
