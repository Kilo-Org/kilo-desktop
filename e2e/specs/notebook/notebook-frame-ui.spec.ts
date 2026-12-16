import { test } from "../../fixtures/notebook.js";

/*
 * The embedded notebook's UI: its toolbar, a cell, the kernel it starts, and a
 * markdown cell rendering. Running a cell and editing one are not covered here:
 * the editor treats a fresh notebook's cell as a display lock until an agent is
 * watching, so a packaged test cannot drive either; those paths stay with the
 * kernel, pane and interaction tests.
 */
test.describe("Notebook frame UI @packaged", () => {
	test.afterEach(async ({ notebookPage }, testInfo) => {
		// The diagnostics fixture attaches the failure screenshot and page HTML
		// after this hook; keep the session a failed test opened so they show it.
		if (testInfo.status !== testInfo.expectedStatus) return;
		await notebookPage.cleanup();
	});

	test("Verify the notebook shell renders its toolbar, an empty cell, and a kernel", async ({
		appShellPage,
		notebookPage,
	}) => {
		await appShellPage.verifyShellIsLoaded();
		await notebookPage.openLauncher();
		const paneId = await notebookPage.launchNotebook();
		await notebookPage.verifyNotebookShell(paneId);
		await notebookPage.verifyKernelConnected(paneId);
	});

	test("Verify adding a markdown cell renders its heading", async ({
		appShellPage,
		notebookPage,
	}) => {
		await appShellPage.verifyShellIsLoaded();
		await notebookPage.openLauncher();
		const paneId = await notebookPage.launchNotebook();
		await notebookPage.verifyKernelConnected(paneId);
		await notebookPage.verifyMarkdownCellRenders(paneId);
	});
});
