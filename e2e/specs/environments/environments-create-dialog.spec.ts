import { test } from "../../fixtures/environments.js";
import { environmentsData, uniqueEnvironmentName } from "../../testdata/environments.js";
import { CONDA_ENVIRONMENTS_SECTION } from "../../testdata/settings.js";

/**
 * The Create environment popup against the real conda bridge: the location
 * comes from `conda.info` and Create is gated by main's prefix check, which reads
 * the sandbox's filesystem. Creation cases use sandbox-only names and also cover
 * package selection, package removal, and creating an environment with a package.
 */
test.describe("Conda Environments create popup", () => {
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
		await environmentsPage.dismissCreateDialogIfOpen();
		await settingsPage.returnToAppIfOpen();
	});

	test("verify the create dialog opens with a location filled from conda", async ({
		environmentsPage,
	}) => {
		await environmentsPage.openCreateDialog();
	});

	test("verify the sandbox directory is listed in the location picker", async ({
		environmentsPage,
	}) => {
		await environmentsPage.openCreateDialog();
		await environmentsPage.verifySandboxLocationIsOffered();
	});

	test("verify the seeded environment name is rejected", async ({ environmentsPage }) => {
		await environmentsPage.openCreateDialog();
		await environmentsPage.verifySeededNameIsRejected();
	});

	test("verify conda's reserved environment name is rejected", async ({ environmentsPage }) => {
		await environmentsPage.openCreateDialog();
		await environmentsPage.verifyReservedNameIsRejected();
	});

	test("verify Create is enabled for an available environment name", async ({
		environmentsPage,
	}) => {
		await environmentsPage.openCreateDialog();
		await environmentsPage.verifyFreeNameIsCreatable();
	});

	test("verify a new environment is created and listed on the page", async ({
		environmentsPage,
	}) => {
		await environmentsPage.openCreateDialog();
		await environmentsPage.createEnvironment(environmentsData.createdEnvName);
		await environmentsPage.cancelCreateDialog();
		await environmentsPage.verifyEnvironmentListed(environmentsData.createdEnvName);
	});

	test("verify the create dialog validates empty and malformed names", async ({
		environmentsPage,
	}) => {
		await environmentsPage.openCreateDialog();
		await environmentsPage.verifyCreateNameValidation();
		await environmentsPage.cancelCreateDialog();
	});

	test("verify toggling the local channel filters the create package search", async ({
		environmentsPage,
	}) => {
		const localPackage = environmentsData.packageActions.packageName;
		const secondaryPackage = environmentsData.edgeFlows.secondaryChannelPackage;
		await environmentsPage.openCreateDialog();
		await environmentsPage.selectSandboxCreateChannels();
		await environmentsPage.verifyCreatePackagesAvailable(localPackage);
		await environmentsPage.verifyCreatePackagesAvailable(secondaryPackage);
		await environmentsPage.toggleCreateLocalChannel(false);
		await environmentsPage.verifyCreatePackageHidden(localPackage);
		await environmentsPage.verifyCreatePackagesAvailable(secondaryPackage);
		await environmentsPage.toggleCreateLocalChannel(true);
		await environmentsPage.verifyCreatePackagesAvailable(localPackage);
		await environmentsPage.verifyCreatePackagesAvailable(secondaryPackage);
		await environmentsPage.cancelCreateDialog();
	});

	test("verify removing a selected package clears the create dialog's selection", async ({
		environmentsPage,
	}) => {
		await environmentsPage.openCreateDialog();
		await environmentsPage.selectCreatePackage(environmentsData.packageActions.packageName);
		await environmentsPage.removeSelectedCreatePackage(environmentsData.packageActions.packageName);
		await environmentsPage.cancelCreateDialog();
	});

	test("verify a package selected in the create dialog is installed in the new environment", async ({
		environmentsPage,
	}) => {
		const name = uniqueEnvironmentName(environmentsData.createPackage.envNamePrefix);
		await environmentsPage.openCreateDialog();
		await environmentsPage.selectCreatePackage(environmentsData.packageActions.packageName);
		await environmentsPage.createEnvironment(name);
		await environmentsPage.cancelCreateDialog();
		await environmentsPage.openEnvironment(name);
		await environmentsPage.verifyPackagesListed([environmentsData.packageActions.packageName]);
	});
});
