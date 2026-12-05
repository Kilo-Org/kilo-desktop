import { test } from "../../fixtures/work-sessions.js";

test.describe("Sessions settings @smoke", () => {
	test("shows the automatic archive rules with their defaults and turns the inactivity rule off and on again", async ({
		appShellPage,
		sessionSettingsPage,
	}) => {
		await appShellPage.verifyShellIsLoaded();
		await appShellPage.openSettings();
		await sessionSettingsPage.open();
		await sessionSettingsPage.verifyDefaults();

		await sessionSettingsPage.setInactive(false);
		await sessionSettingsPage.setInactive(true);

		await appShellPage.leaveSettings();
		await appShellPage.verifyShellIsLoaded();
	});
});
