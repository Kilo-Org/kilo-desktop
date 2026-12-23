import { ActivityPage } from "../pages/activity/activity-page.js";
import { test as shellTest } from "./shell.js";

export const test = shellTest.extend<{ activityPage: ActivityPage }>({
	// oxlint-disable-next-line no-empty-pattern -- Playwright requires `{}` destructuring
	activityPage: async ({}, use) => {
		await use(new ActivityPage());
	},
});
