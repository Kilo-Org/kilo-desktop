import { test } from "../../fixtures/environments.js";
import { environmentsData, uniqueEnvironmentName } from "../../testdata/environments.js";
import { CONDA_ENVIRONMENTS_SECTION } from "../../testdata/settings.js";

const { cloneEnvName } = environmentsData.packageActions;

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

	test("verify an environment can be cloned from the page", async ({ environmentsPage }) => {
		const name = uniqueEnvironmentName(cloneEnvName);
		const cloneName = `${name}-clone`;
		await environmentsPage.createEmptyEnvironment(name);
		await environmentsPage.cloneEnvironment(name, cloneName);
		await environmentsPage.verifyEnvironmentCloned(cloneName);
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
		await environmentsPage.cancelCloneDialog();
		await environmentsPage.verifyEnvironmentListed(environmentsData.seededEnvName);
	});

	test("verify the clone dialog can be dismissed with the close button", async ({
		environmentsPage,
	}) => {
		await environmentsPage.openCloneDialog(environmentsData.seededEnvName);
		await environmentsPage.closeCloneDialog();
		await environmentsPage.verifyEnvironmentListed(environmentsData.seededEnvName);
	});
});
