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
		// The happy path opens Create (to make the source) before Clone, so a failure before its
		// cancel leaves the Create dialog open; dismiss both before closing Settings, or the Escape
		// meant for Settings lands on the leftover dialog.
		await environmentsPage.dismissCloneDialogIfOpen();
		await environmentsPage.dismissCreateDialogIfOpen();
		await settingsPage.returnToAppIfOpen();
	});

	// A clone copies a real bridge-created environment (a hand-seeded env is not a valid clone
	// source). Creating the source and cloning it are both fast offline bridge operations, so this
	// stays within the default timeout; package-content preservation is the bridge's own concern.
	test("verify an environment can be cloned from the page", async ({ environmentsPage }) => {
		const name = uniqueEnvironmentName(cloneEnvName);
		const cloneName = `${name}-clone`;
		await environmentsPage.createEmptyEnvironment(name);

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
