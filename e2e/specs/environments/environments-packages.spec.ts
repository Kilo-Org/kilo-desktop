import { test } from "../../fixtures/environments.js";
import { environmentsData, uniqueEnvironmentName } from "../../testdata/environments.js";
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

	test.afterEach(async ({ environmentsPage, settingsPage }) => {
		await environmentsPage.dismissDeleteDialogIfOpen();
		await settingsPage.returnToAppIfOpen();
	});

	test("verify an environment can be deleted from the page", async ({ environmentsPage }) => {
		const name = uniqueEnvironmentName(deleteEnvName);
		await environmentsPage.createEmptyEnvironment(name);
		await environmentsPage.deleteEnvironment(name);
		await environmentsPage.verifyEnvironmentDeleted(name);
	});

	test("verify cancelling delete from the row menu keeps the environment", async ({
		environmentsPage,
	}) => {
		await environmentsPage.openDeleteDialogFromRow(environmentsData.seededEnvName);
		await environmentsPage.cancelDeleteDialog();
		await environmentsPage.verifyEnvironmentListed(environmentsData.seededEnvName);
	});

	test("verify a package can be added to an environment", async ({ environmentsPage }) => {
		const name = uniqueEnvironmentName(packageEnvName);
		await environmentsPage.createEmptyEnvironment(name);
		await environmentsPage.addPackage(name, packageName);
		await environmentsPage.verifyPackageInstalled(packageName);
	});

	test("verify a package can be removed from an environment", async ({ environmentsPage }) => {
		const name = uniqueEnvironmentName(removeEnvName);
		await environmentsPage.createEmptyEnvironment(name);
		await environmentsPage.addPackage(name, packageName);
		await environmentsPage.verifyPackageInstalled(packageName);
		await environmentsPage.removePackage(packageName);
		await environmentsPage.verifyPackageRemoved(packageName);
	});
});
