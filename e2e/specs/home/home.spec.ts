import { test } from "../../fixtures/home.js";

test("Home opens with both sources ready to connect @packaged @smoke", async ({
	appShellPage,
	homePage,
}) => {
	await appShellPage.verifyShellIsLoaded();
	await homePage.open();
	await homePage.verifyFirstRun();
});
