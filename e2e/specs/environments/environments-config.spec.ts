import { test } from "../../fixtures/environments.js";
import { environmentsData } from "../../testdata/environments.js";
import { CONDA_ENVIRONMENTS_SECTION } from "../../testdata/settings.js";

test.describe("Conda Environments configuration @smoke", () => {
	test.beforeEach(async ({ appShellPage, settingsPage, environmentsPage }) => {
		await appShellPage.verifyShellIsLoaded();
		await appShellPage.openSettings();
		await settingsPage.verifySectionListed(
			CONDA_ENVIRONMENTS_SECTION,
			environmentsData.flagMissingMessage,
		);
		await settingsPage.openSection(CONDA_ENVIRONMENTS_SECTION);
		await environmentsPage.waitForEnvironmentsLoaded();
		await settingsPage.verifySectionOpened(CONDA_ENVIRONMENTS_SECTION);
	});

	test.afterEach(async ({ settingsPage }) => {
		await settingsPage.returnToAppIfOpen();
	});

	test("verify the package channel list reflects the configured channels", async ({
		environmentsPage,
	}) => {
		await environmentsPage.openAddPackageDialog(environmentsData.seededEnvName);
		await environmentsPage.verifyPackageChannels();
		await environmentsPage.cancelAddPackageDialog();
	});

	test("verify the environment detail reflects the installed Python version", async ({
		environmentsPage,
	}) => {
		await environmentsPage.verifyPythonVersion(
			environmentsData.pythonEnvName,
			environmentsData.pythonVersion,
		);
	});

	test("verify the create package list's first page loads within two seconds", async ({
		environmentsPage,
	}) => {
		await environmentsPage.verifyCreatePackageListLoadsWithin(
			environmentsData.packageActions.packageName,
			environmentsData.createPackageListBudgetMs,
		);
		await environmentsPage.cancelCreateDialog();
	});
});
