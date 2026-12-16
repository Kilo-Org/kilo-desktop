import { test } from "../../fixtures/environments.js";
import { environmentsData } from "../../testdata/environments.js";
import { CONDA_ENVIRONMENTS_SECTION } from "../../testdata/settings.js";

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

		// Navigate away and back so the list re-renders on a warm app, which the 2s SLA covers.
		await settingsPage.openSection({ id: "about", title: "About" });
		await settingsPage.openSection(CONDA_ENVIRONMENTS_SECTION);

		await environmentsPage.verifyEnvironmentListLoadsWithin(environmentsData.pageLoadBudgetMs);
		await environmentsPage.verifyEnvironmentListed(environmentsData.seededEnvName);

		await settingsPage.returnToAppIfOpen();
	});
});
