import { readFile, rm } from "node:fs/promises";
import path from "node:path";

import { createNotebookWorkspace, expect, test } from "../../fixtures/notebook.js";
import type { NotebookWorkspace } from "../../pages/notebook/notebook-page.js";
import { notebookData } from "../../testdata/notebook/notebook.js";

/*
 * The workspace `environment.yml` kilo.notebook writes for a new untitled
 * notebook, and the files that make it stand aside. The decision is
 * filesystem-only; the frame is not inspected.
 *
 * The decision is made before the frame connects, and the frame can take a
 * while (or fail on a cold runtime), so each case waits for the notebook's
 * room, which is the point preparation has run, rather than for the frame.
 */
const { environmentFile } = notebookData;

async function readEnvironmentFile(directory: string): Promise<string | undefined> {
	return readFile(path.join(directory, environmentFile.name), "utf8").catch(
		(error: NodeJS.ErrnoException) => {
			if (error.code === "ENOENT") return undefined;
			throw error;
		},
	);
}

async function withWorkspace(
	files: readonly string[],
	use: (workspace: NotebookWorkspace) => Promise<void>,
): Promise<void> {
	const workspace = await createNotebookWorkspace(files);
	try {
		await use(workspace);
	} finally {
		await rm(path.join(workspace.path, environmentFile.name), { force: true });
	}
}

test.describe("Notebook environment file @packaged", () => {
	test.describe.configure({ mode: "serial" });
	const mustRestoreSetting = { value: false };

	test.afterEach(async ({ appShellPage, notebookPage }, testInfo) => {
		// Restore the setting before anything can return early: it persists in the
		// shared worker app, so a failure after it was turned off would otherwise
		// leave every later notebook spec with a different environment. Best-effort,
		// so a restore failure cannot mask the one that failed the test.
		if (mustRestoreSetting.value) {
			mustRestoreSetting.value = false;
			await notebookPage.setEnvironmentFileSetting(true, appShellPage).catch(() => undefined);
		}
		if (testInfo.status !== testInfo.expectedStatus) return;
		await notebookPage.cleanup();
	});

	test("Verify a notebook in a plain workspace writes environment.yml", async ({
		appShellPage,
		notebookPage,
	}) => {
		await appShellPage.verifyShellIsLoaded();
		await withWorkspace([], async (workspace) => {
			await notebookPage.openNotebookInWorkspace(workspace);
			await notebookPage.verifyEnvironmentDecisionSettled();
			await expect
				.poll(() => readEnvironmentFile(workspace.path), {
					message: "A new notebook in a plain workspace should write environment.yml",
				})
				.toContain(environmentFile.dependency);
			const contents = (await readEnvironmentFile(workspace.path)) ?? "";
			expect(contents, "The file should declare the default channel").toContain(
				environmentFile.channels,
			);
			expect(contents, "The file should point its prefix inside the workspace").toContain(
				`prefix: ${JSON.stringify(path.join(workspace.path, ".conda"))}\n`,
			);
		});
	});

	test("Verify a workspace with pyproject.toml gets no environment.yml", async ({
		appShellPage,
		notebookPage,
	}) => {
		await appShellPage.verifyShellIsLoaded();
		await withWorkspace(["pyproject.toml"], async (workspace) => {
			await notebookPage.openNotebookInWorkspace(workspace);
			await notebookPage.verifyEnvironmentDecisionSettled();
			expect(
				await readEnvironmentFile(workspace.path),
				"A workspace with pyproject.toml should keep it and not add environment.yml",
			).toBeUndefined();
		});
	});

	test("Verify a workspace with uv.lock gets no environment.yml", async ({
		appShellPage,
		notebookPage,
	}) => {
		await appShellPage.verifyShellIsLoaded();
		await withWorkspace(["uv.lock"], async (workspace) => {
			await notebookPage.openNotebookInWorkspace(workspace);
			await notebookPage.verifyEnvironmentDecisionSettled();
			expect(
				await readEnvironmentFile(workspace.path),
				"A workspace with uv.lock should keep its uv environment",
			).toBeUndefined();
		});
	});

	test("Verify the setting off writes no environment.yml", async ({
		appShellPage,
		notebookPage,
	}) => {
		await appShellPage.verifyShellIsLoaded();
		await withWorkspace([], async (workspace) => {
			mustRestoreSetting.value = true;
			await notebookPage.setEnvironmentFileSetting(false, appShellPage);
			await notebookPage.openNotebookInWorkspace(workspace);
			await notebookPage.verifyEnvironmentDecisionSettled();

			await notebookPage.setEnvironmentFileSetting(true, appShellPage);
			mustRestoreSetting.value = false;

			// Turning the setting back on must not retrofit the notebook that opened while it was off.
			expect(
				await readEnvironmentFile(workspace.path),
				"With the setting off, a notebook should not write environment.yml",
			).toBeUndefined();
		});
	});
});
