import { test } from "../../fixtures/environments.js";
import { environmentsData, uniqueEnvironmentName } from "../../testdata/environments.js";
import { CONDA_ENVIRONMENTS_SECTION } from "../../testdata/settings.js";

const { cloneEnvName, packageName } = environmentsData.packageActions;

test.describe("Conda Environments clone", () => {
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
		await environmentsPage.dismissCloneDialogIfOpen();
		await settingsPage.returnToAppIfOpen();
	});

	// Cloning copies the source's packages, so the source is given a real package first and the
	// clone must contain it. A bridge that renamed the source or made an empty env would fail here.
	test("verify an environment can be cloned with its packages", async ({ environmentsPage }) => {
		const name = uniqueEnvironmentName(cloneEnvName);
		const cloneName = `${name}-clone`;
		await environmentsPage.createEmptyEnvironment(name);
		await environmentsPage.addPackage(name, packageName);
		await environmentsPage.verifyPackageInstalled(packageName);
		await environmentsPage.backToEnvironmentList();

		await environmentsPage.cloneEnvironment(name, cloneName);
		await environmentsPage.verifyEnvironmentCloned(cloneName);
		await environmentsPage.verifyEnvironmentListed(name);

		await environmentsPage.openEnvironment(cloneName);
		await environmentsPage.verifyPackageInstalled(packageName);
	});

	test("verify the clone dialog rejects an invalid name", async ({ environmentsPage }) => {
		await environmentsPage.openCloneDialog(environmentsData.seededEnvName);
		await environmentsPage.typeCloneName("has space");
		await environmentsPage.submitClone();
		await environmentsPage.verifyCloneNameRejected(
			"Name must start with a letter or digit and contain only letters, digits, '.', '_', or '-'.",
		);
	});

	test("verify the clone dialog rejects an empty name", async ({ environmentsPage }) => {
		await environmentsPage.openCloneDialog(environmentsData.seededEnvName);
		await environmentsPage.typeCloneName("");
		await environmentsPage.submitClone();
		await environmentsPage.verifyCloneNameRejected("Name is required.");
	});

	test("verify the clone dialog can be cancelled", async ({ environmentsPage }) => {
		await environmentsPage.openCloneDialog(environmentsData.seededEnvName);
		await environmentsPage.cancelCloneDialog(environmentsData.seededEnvName);
		await environmentsPage.verifyEnvironmentListed(environmentsData.seededEnvName);
	});

	test("verify the clone dialog can be dismissed with the close button", async ({
		environmentsPage,
	}) => {
		await environmentsPage.openCloneDialog(environmentsData.seededEnvName);
		await environmentsPage.closeCloneDialog(environmentsData.seededEnvName);
		await environmentsPage.verifyEnvironmentListed(environmentsData.seededEnvName);
	});
});
