import { test } from "../../fixtures/notebook.js";

/*
 * A chat and a notebook in one workspace: the chat takes the prompt and a
 * notebook pane the agent would work in opens beside it. What the agent's
 * notebook tools then do is covered by the plugin's own tests; driving a tool
 * call from a stub reply needs a live agent session, which a packaged spec
 * cannot yet produce.
 */
test.describe("Notebook beside a chat @packaged", () => {
	const marker = "NOTEBOOK-CHAT-9d31";

	test.afterEach(async ({ notebookPage }, testInfo) => {
		// The diagnostics fixture attaches the failure screenshot and page HTML
		// after this hook; keep the session a failed test opened so they show it.
		if (testInfo.status !== testInfo.expectedStatus) return;
		await notebookPage.cleanup();
	});

	test("Verify a notebook opens beside the chat that runs in its workspace", async ({
		appShellPage,
		notebookPage,
		notebookWorkspace,
	}) => {
		await appShellPage.verifyShellIsLoaded();
		const paneId = await notebookPage.openNotebookBesideChat(
			notebookWorkspace,
			marker,
			appShellPage,
		);
		await notebookPage.verifyTabChrome(paneId);
		await notebookPage.verifyChatHoldsPrompt(marker);
	});
});
