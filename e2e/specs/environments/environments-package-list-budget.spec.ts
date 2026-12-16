import { test as environmentsTest } from "../../fixtures/environments.js";
import { environmentsData } from "../../testdata/environments.js";
import { CONDA_ENVIRONMENTS_SECTION } from "../../testdata/settings.js";

// Its own app instance: the first-package-page budget must measure a cold repodata load, so no
// other environments spec may warm the shared findRepodata cache before it runs.
const test = environmentsTest.extend({ appIsolationKey: "environments-package-list-budget" });

test.describe("Conda Environments package list budget @smoke", () => {
	test("verify the create package list's first page loads within two seconds", async ({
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
		await environmentsPage.waitForEnvironmentsLoaded();
		await settingsPage.verifySectionOpened(CONDA_ENVIRONMENTS_SECTION);

		await environmentsPage.verifyCreatePackageListLoadsWithin(
			environmentsData.packageActions.packageName,
			environmentsData.createPackageListBudgetMs,
		);
		await environmentsPage.cancelCreateDialog();
		await settingsPage.returnToAppIfOpen();
	});
});
