import { test } from "../../fixtures/environments.js";
import { environmentsData, uniqueEnvironmentName } from "../../testdata/environments.js";
import { CONDA_ENVIRONMENTS_SECTION } from "../../testdata/settings.js";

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
		// If the clone or an earlier step fails, either dialog can still be open; dismiss both
		// before closing Settings, or the Escape meant for Settings lands on the leftover dialog.
		// Both dismissals use the enabled Close button, so a still-running clone cannot block them.
		await environmentsPage.dismissCloneDialogIfOpen();
		await environmentsPage.dismissCreateDialogIfOpen();
		await settingsPage.returnToAppIfOpen();
	});

	// The source is seeded on disk in the Conda fixture (a prefix with conda-meta is a valid clone
	// source) so the spec spends its test budget on the clone, not a bridge create.
	// Package-content preservation is the bridge's own concern.
	test("verify an environment can be cloned from the page", async ({ environmentsPage }) => {
		const name = environmentsData.packageActions.cloneEnvName;
		const cloneName = uniqueEnvironmentName("clone-copy");

		await environmentsPage.cloneEnvironment(name, cloneName);
		await environmentsPage.verifyEnvironmentCloned(cloneName);
		// The source stays listed: cloning a copy, not a rename.
		await environmentsPage.verifyEnvironmentListed(name);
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

	test("verify the clone dialog can be cancelled without cloning", async ({ environmentsPage }) => {
		await environmentsPage.openCloneDialog(environmentsData.seededEnvName);
		// The dialog prefills "<source>-copy"; Cancel must not create it.
		await environmentsPage.cancelCloneDialog();
		await environmentsPage.verifyNoEnvironmentCloned(`${environmentsData.seededEnvName}-copy`);
	});

	test("verify the clone dialog can be dismissed with the close button without cloning", async ({
		environmentsPage,
	}) => {
		await environmentsPage.openCloneDialog(environmentsData.seededEnvName);
		await environmentsPage.closeCloneDialog();
		await environmentsPage.verifyNoEnvironmentCloned(`${environmentsData.seededEnvName}-copy`);
	});
});
