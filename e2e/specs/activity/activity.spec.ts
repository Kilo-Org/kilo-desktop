import { test } from "../../fixtures/activity.js";

test("Activity opens with every source ready to connect @packaged @smoke", async ({
	appShellPage,
	activityPage,
}) => {
	await appShellPage.verifyShellIsLoaded();
	await activityPage.open();
	await activityPage.verifyFirstRun();
});

test("a task added by hand is kept, and moves to Done when checked off @smoke", async ({
	appShellPage,
	activityPage,
}) => {
	await appShellPage.verifyShellIsLoaded();
	await activityPage.open();
	await activityPage.addTask("Plan the offsite");
	await activityPage.completeTask("Plan the offsite");
	await activityPage.openTab("done");
	await activityPage.verifyTaskShown("Plan the offsite");
});
