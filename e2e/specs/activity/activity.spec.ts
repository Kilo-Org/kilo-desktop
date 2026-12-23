import { test } from "../../fixtures/activity.js";

test("Activity opens with both sources ready to connect @packaged @smoke", async ({
	appShellPage,
	activityPage,
}) => {
	await appShellPage.verifyShellIsLoaded();
	await activityPage.open();
	await activityPage.verifyFirstRun();
});
