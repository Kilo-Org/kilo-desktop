import { test } from "../../fixtures/environments.js";
import { environmentsData } from "../../testdata/environments.js";
import { CONDA_ENVIRONMENTS_SECTION, type SettingsSection } from "../../testdata/settings.js";

const ABOUT_SECTION: SettingsSection = { id: "about", title: "About" };

// The 2s budget is the page's warm SLA: sign-in and the bridge's cold start are budgeted by
// `waitForEnvironmentsLoaded` (up to `settledTimeoutMs`), so the timing test runs against a warm
// app that has already loaded the list once and then re-opens the section.
test.describe("Conda Environments page load time @smoke", () => {
	test("verify loading the Environments page displays the environment list within two seconds", async ({
		appShellPage,
		settingsPage,
		environmentsPage,
	}) => {
		await appShellPage.verifyShellIsLoaded();
		await appShellPage.openSettings();
		await settingsPage.verifySectionListed(
			CONDA_ENVIRONMENTS_SECTION,
			environmentsData.flagMissingMessage,
		);
		await settingsPage.openSection(CONDA_ENVIRONMENTS_SECTION);
		// First load pays sign-in and the bridge cold start; leave it out of the 2s measurement.
		await environmentsPage.waitForEnvironmentsLoaded();
		await settingsPage.verifySectionOpened(CONDA_ENVIRONMENTS_SECTION);

		// Leave to a different section and confirm it opened, so the list is really unmounted.
		await settingsPage.openSection(ABOUT_SECTION);
		await settingsPage.verifySectionOpened(ABOUT_SECTION);

		// Arm the in-renderer observer before navigating back, so the 2s measures the page's render
		// in the renderer rather than Playwright's polling cadence.
		await environmentsPage.armEnvironmentListLoadObserver(environmentsData.seededEnvName);
		await settingsPage.openSection(CONDA_ENVIRONMENTS_SECTION);
		await environmentsPage.verifyEnvironmentListLoadWithin(environmentsData.pageLoadBudgetMs);

		await settingsPage.returnToAppIfOpen();
	});
});
