import { EXAMPLE_PLUGIN_FOLDER, test } from "../../fixtures/shell/user-plugins.js";

test.describe("User plugins @smoke @packaged", () => {
	test("loads an approved plugin from the plugins folder into the packaged app", async ({
		appShellPage,
		userPluginsPage,
		userPluginsProfile,
	}) => {
		const firstLaunch = await userPluginsProfile.launch();
		await appShellPage.verifyShellIsLoaded();
		await appShellPage.openSettings();
		await userPluginsPage.open();
		await userPluginsPage.enable();
		await userPluginsProfile.allowApprovals(firstLaunch);
		await userPluginsPage.approve(EXAMPLE_PLUGIN_FOLDER);

		await userPluginsProfile.launch();
		await appShellPage.verifyShellIsLoaded();
		await appShellPage.openSettings();
		await userPluginsPage.open();
		await userPluginsPage.verifyActive(EXAMPLE_PLUGIN_FOLDER);
		await userPluginsPage.openExamplePage();
		await userPluginsPage.countOnce();
	});
});
