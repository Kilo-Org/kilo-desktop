import { ActivityPage } from "../pages/activity/activity-page.js";
import { test as chatTest } from "./chat.js";

/** Activity in an app of its own, with chat's pages at hand: starting a task sends it to Kilo. */
export const test = chatTest.extend<{ activityPage: ActivityPage }>({
	appIsolationKey: "activity",
	// oxlint-disable-next-line no-empty-pattern -- Playwright requires `{}` destructuring
	activityPage: async ({}, use) => {
		await use(new ActivityPage());
	},
});
