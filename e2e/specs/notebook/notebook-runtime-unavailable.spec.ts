import { test } from "../../fixtures/notebook/runtime-unavailable.js";

// Its own worker app, launched against a runtime endpoint nothing listens on.
// A worker option can't be set inside a describe group, so this lives in its own file.
test.describe("Notebook runtime unavailable @packaged", () => {
	test.afterEach(async ({ notebookPage }, testInfo) => {
		if (testInfo.status !== testInfo.expectedStatus) return;
		await notebookPage.cleanup();
	});

	test("Verify an unavailable runtime explains itself and retries in place", async ({
		appShellPage,
		notebookPage,
		runtimeSocketPath,
	}) => {
		await appShellPage.verifyShellIsLoaded();
		await notebookPage.verifyRuntimeUnavailable(runtimeSocketPath);
	});
});
