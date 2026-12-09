import { test } from "../../fixtures/notebook.js";

/*
 * Notebook UI surfaces. The placeholder for a build with no notebook bundle,
 * the open-error card, and the transient "Preparing the notebook environment…"
 * / "Opening notebook…" states are covered by NotebookPane's browser tests:
 * a packaged app always ships its bundle and cannot make the host refuse a
 * notebook without racing the files watcher, and those states can settle
 * before a test could observe them.
 */
test.describe("Notebook UI @packaged", () => {
	test.afterEach(async ({ notebookPage }, testInfo) => {
		// The diagnostics fixture attaches the failure screenshot and page HTML
		// after this hook; keep the session a failed test opened so they show it.
		if (testInfo.status !== testInfo.expectedStatus) return;
		await notebookPage.cleanup();
	});

	test("Verify the launcher card opens a notebook by pointer and keyboard", async ({
		appShellPage,
		notebookPage,
	}) => {
		await appShellPage.verifyShellIsLoaded();
		await notebookPage.openLauncher();
		await notebookPage.verifyLauncherCard();
		const pointerPane = await notebookPage.launchNotebook();
		await notebookPage.verifyTabChrome(pointerPane);
		await notebookPage.openLauncher();
		const keyboardPane = await notebookPage.launchNotebookWithKeyboard();
		await notebookPage.verifyTabChrome(keyboardPane);
	});

	test("Verify the palette lists the open notebook command and opens one", async ({
		appShellPage,
		notebookPage,
	}) => {
		await appShellPage.verifyShellIsLoaded();
		await notebookPage.openLauncher();
		await notebookPage.startEmptySession();
		await notebookPage.verifyCommandEntry();
		const paneId = await notebookPage.openNotebookFromCommand();
		await notebookPage.verifyTabChrome(paneId);
	});

	test("Verify an untitled notebook tab closes accessibly and offers no Copy path", async ({
		appShellPage,
		notebookPage,
	}) => {
		await appShellPage.verifyShellIsLoaded();
		await notebookPage.openLauncher();
		const paneId = await notebookPage.launchNotebook();
		await notebookPage.verifyTabChrome(paneId);
		await notebookPage.verifyTabMenuOmitsCopyPath(paneId);
	});

	test("Verify a file-backed notebook opens, titles its tab, and offers Copy path", async ({
		appShellPage,
		notebookPage,
		notebookWorkspace,
	}) => {
		await appShellPage.verifyShellIsLoaded();
		const paneId = await notebookPage.openFileNotebook(
			notebookWorkspace,
			notebookWorkspace.fileName,
		);
		await notebookPage.verifyTabChrome(paneId, /analysis/);
		await notebookPage.verifyTabMenuOffersCopyPath(paneId);
		await notebookPage.verifyFrameReady(paneId);
	});

	test("Verify the notebook frame is titled, allowed the clipboard, and not sandboxed", async ({
		appShellPage,
		notebookPage,
	}) => {
		await appShellPage.verifyShellIsLoaded();
		await notebookPage.openLauncher();
		const paneId = await notebookPage.launchNotebook();
		await notebookPage.verifyFrameVisible(paneId);
		await notebookPage.verifyFrameAttributes(paneId);
	});

	test("Verify two notebooks in one session keep separate tabs and documents", async ({
		appShellPage,
		notebookPage,
	}) => {
		await appShellPage.verifyShellIsLoaded();
		const [first, second] = await notebookPage.openTwoNotebooks();
		await notebookPage.verifyTabChrome(first);
		await notebookPage.verifyTabChrome(second);
		await notebookPage.verifyTwoNotebooksPreserved(first, second);
	});

	test("Verify the carousel toggle and a session switch keep the notebook panes", async ({
		appShellPage,
		notebookPage,
	}) => {
		await appShellPage.verifyShellIsLoaded();
		const [first, second] = await notebookPage.openTwoNotebooks();
		await notebookPage.verifyCarouselToggle(first, second);
		await notebookPage.verifySessionSwitchRestoresPanes("Notebook restore session", [
			first,
			second,
		]);
	});

	test("Verify the notebook tab and panel stay visible at the minimum window size and zoom", async ({
		appShellPage,
		notebookPage,
	}) => {
		await appShellPage.verifyShellIsLoaded();
		await notebookPage.openLauncher();
		const paneId = await notebookPage.launchNotebook();
		await notebookPage.verifyFrameVisible(paneId);
		await notebookPage.verifyChromeAtMinimumWindowSize(paneId);
	});
});
