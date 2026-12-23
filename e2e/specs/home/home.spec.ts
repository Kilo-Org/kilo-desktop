import { test } from "../../fixtures/home.js";

test("Home opens with both sources awaiting consent @packaged @smoke", async ({
	appShellPage,
	homePage,
}) => {
	await appShellPage.verifyShellIsLoaded();
	await homePage.open();
	await homePage.verifyFirstRun();
});
