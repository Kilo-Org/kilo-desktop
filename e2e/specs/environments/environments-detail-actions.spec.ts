import { test } from "../../fixtures/environments.js";
import { environmentsData, uniqueEnvironmentName } from "../../testdata/environments.js";
import { CONDA_ENVIRONMENTS_SECTION } from "../../testdata/settings.js";

const { detailActions } = environmentsData;

test.describe("Conda Environments detail", () => {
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
		await environmentsPage.dismissCloneDialogIfOpen();
		await settingsPage.returnToAppIfOpen();
	});

	test("verify opening an environment shows its detail and back returns to the list", async ({
		environmentsPage,
	}) => {
		await environmentsPage.verifyEnvironmentDetail(environmentsData.seededEnvName);
		await environmentsPage.goBackToEnvironmentList();
		await environmentsPage.verifyEnvironmentListed(environmentsData.seededEnvName);
	});

	test("verify cloning an environment from its detail lists the copy", async ({
		environmentsPage,
	}) => {
		const cloneName = uniqueEnvironmentName(detailActions.cloneNamePrefix);
		await environmentsPage.openCloneDialogFromDetail(detailActions.cloneEnvName);
		await environmentsPage.typeCloneName(cloneName);
		await environmentsPage.submitClone();
		await environmentsPage.waitForCloneDialogToClose();
		await environmentsPage.goBackToEnvironmentList();
		await environmentsPage.verifyEnvironmentCloned(cloneName);
		await environmentsPage.verifyEnvironmentListed(detailActions.cloneEnvName);
	});

	test("verify cancelling delete from the detail keeps the environment", async ({
		environmentsPage,
	}) => {
		await environmentsPage.openDeleteDialogFromDetail(detailActions.deleteEnvName);
		await environmentsPage.cancelDeleteDialog();
		await environmentsPage.verifyEnvironmentDetailHeading(detailActions.deleteEnvName);
		await environmentsPage.goBackToEnvironmentList();
		await environmentsPage.verifyEnvironmentListed(detailActions.deleteEnvName);
	});

	test("verify deleting an environment from the detail removes it and returns to the list", async ({
		environmentsPage,
	}) => {
		await environmentsPage.openDeleteDialogFromDetail(detailActions.deleteEnvName);
		await environmentsPage.deleteEnvironmentFromDetail(detailActions.deleteEnvName);
		await environmentsPage.verifyEnvironmentHiddenByName(detailActions.deleteEnvName);
	});
});
