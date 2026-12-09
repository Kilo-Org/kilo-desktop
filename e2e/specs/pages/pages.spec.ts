import { test } from "../../fixtures/pages.js";

test.describe("Pages @smoke @packaged", () => {
	test("opens a Pages pane from the launcher and settles", async ({ appShellPage, pagesPage }) => {
		await appShellPage.verifyShellIsLoaded();
		await pagesPage.startPagesSession();
		await pagesPage.verifySettled();
	});
});
