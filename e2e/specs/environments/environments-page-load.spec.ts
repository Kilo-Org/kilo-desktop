import { test } from "../../fixtures/environments.js";
import { environmentsData } from "../../testdata/environments.js";
import { CONDA_ENVIRONMENTS_SECTION, SETTINGS_SECTIONS } from "../../testdata/settings.js";

const aboutSection = SETTINGS_SECTIONS.find((section) => section.id === "about");

// The 2s budget is the page's warm SLA: sign-in and the bridge's cold start are budgeted by
// `waitForEnvironmentsLoaded` (up to `settledTimeoutMs`), so the timing test runs against a warm
// app that has already loaded the list once and then re-opens the section. Not `@smoke`: a
// wall-clock assertion on a shared runner should not gate unrelated changes.
test.describe("Conda Environments page load time", () => {
	test.afterEach(async ({ settingsPage }) => {
		await settingsPage.returnToAppIfOpen();
	});

	test("verify loading the Environments page displays the environment list within two seconds", async ({
		appShellPage,
		settingsPage,
		environmentsPage,
	}) => {
		if (!aboutSection) throw new Error('Settings should list the "about" section');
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
		await settingsPage.openSection(aboutSection);
		await settingsPage.verifySectionOpened(aboutSection);

		// Arm the in-renderer observer immediately before navigating back: it records the frame
		// before the seeded row and the frame that paints it, so only the page's own render time is
		// charged to the 2s budget.
		await environmentsPage.armEnvironmentListLoadObserver(environmentsData.seededEnvName);
		await settingsPage.openSection(CONDA_ENVIRONMENTS_SECTION);
		await environmentsPage.verifyEnvironmentListLoadWithin(environmentsData.pageLoadBudgetMs);
	});
});
