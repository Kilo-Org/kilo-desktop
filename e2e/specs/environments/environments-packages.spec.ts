import { test } from "../../fixtures/environments.js";
import { environmentsData } from "../../testdata/environments.js";
import { CONDA_ENVIRONMENTS_SECTION } from "../../testdata/settings.js";

const { packageName, packageEnvName, removeEnvName, deleteEnvName } =
	environmentsData.packageActions;

test.describe("Conda Environments actions", () => {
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

	test("verify an environment can be deleted from the page", async ({ environmentsPage }) => {
		await environmentsPage.deleteEnvironment(deleteEnvName);
		await environmentsPage.verifyEnvironmentDeleted(deleteEnvName);
	});

	test("verify a package can be added to an environment", async ({ environmentsPage }) => {
		await environmentsPage.addPackage(packageEnvName, packageName);
		await environmentsPage.verifyPackageInstalled(packageName);
	});

	test("verify a package can be removed from an environment", async ({ environmentsPage }) => {
		await environmentsPage.addPackage(removeEnvName, packageName);
		await environmentsPage.verifyPackageInstalled(packageName);
		await environmentsPage.removePackage(packageName);
		await environmentsPage.verifyPackageRemoved(packageName);
	});
});
