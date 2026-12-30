import { test } from "../../fixtures/environments.js";
import { environmentsData } from "../../testdata/environments.js";
import { CONDA_ENVIRONMENTS_SECTION } from "../../testdata/settings.js";

const { packageActions, packageDetail, packageEdges } = environmentsData;

test.describe("Conda Environments packages", () => {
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

	test("verify an environment with no packages shows the empty state", async ({
		environmentsPage,
	}) => {
		await environmentsPage.verifyNoPackagesInstalled(environmentsData.seededEnvName);
	});

	test("verify installed packages show their version, source and channel", async ({
		environmentsPage,
	}) => {
		await environmentsPage.verifyInstalledPackages(packageDetail.envName, packageDetail.packages);
	});

	test("verify installed packages can be filtered by name and cleared", async ({
		environmentsPage,
	}) => {
		await environmentsPage.openEnvironment(packageDetail.envName);
		await environmentsPage.searchInstalledPackages(packageDetail.searchQuery);
		await environmentsPage.verifyPackageFilter(
			packageDetail.searchVisibleName,
			packageDetail.packages
				.map((pkg) => pkg.name)
				.filter((name) => name !== packageDetail.searchVisibleName),
		);
		await environmentsPage.searchInstalledPackages(packageDetail.noMatchQuery);
		await environmentsPage.verifyNoPackagesMatch(packageDetail.noMatchQuery);
		await environmentsPage.clearPackageFilters();
		await environmentsPage.verifyPackagesListed(packageDetail.packages.map((pkg) => pkg.name));
	});

	test("verify cancelling a package removal keeps it installed", async ({ environmentsPage }) => {
		await environmentsPage.openEnvironment(packageDetail.envName);
		await environmentsPage.openRemovePackageDialog(packageActions.packageName);
		await environmentsPage.cancelRemovePackageDialog();
		await environmentsPage.verifyPackageRemovalCancelled(
			packageDetail.envName,
			packageActions.packageName,
		);
		await environmentsPage.verifyPackagesListed([packageActions.packageName]);
	});

	test("verify the Add Package search shows an empty state for an unknown package", async ({
		environmentsPage,
	}) => {
		await environmentsPage.openAddPackageDialog(environmentsData.seededEnvName);
		await environmentsPage.selectLocalPackageChannel();
		await environmentsPage.searchAvailablePackages(packageDetail.addSearchNoMatchQuery);
		await environmentsPage.verifyNoAvailablePackages(packageDetail.addSearchNoMatchQuery);
		await environmentsPage.cancelAddPackageDialog();
		await environmentsPage.verifyPackageListEmpty();
	});

	test("verify an installed package cannot be selected again in Add Package", async ({
		environmentsPage,
	}) => {
		await environmentsPage.openAddPackageDialog(packageDetail.envName);
		await environmentsPage.selectLocalPackageChannel();
		await environmentsPage.searchAvailablePackages(packageActions.packageName);
		await environmentsPage.verifyInstalledPackageLocked(packageActions.packageName);
		await environmentsPage.cancelAddPackageDialog();
	});

	test("verify packages can be selected and removed in bulk", async ({ environmentsPage }) => {
		const packageNames = packageDetail.bulkRemovePackages.map((pkg) => pkg.name);
		await environmentsPage.openEnvironment(packageDetail.bulkRemoveEnvName);
		await environmentsPage.verifyPackagesListed(packageNames);
		for (const name of packageNames) {
			await environmentsPage.selectPackageForRemoval(name);
		}
		await environmentsPage.verifyBulkSelectionCount(packageNames.length);
		await environmentsPage.openBulkRemoveDialog(packageNames);
		await environmentsPage.confirmBulkRemove(packageNames);
		await environmentsPage.verifyPackageListEmpty();
	});

	test("verify an outdated package shows an update and can be updated", async ({
		environmentsPage,
	}) => {
		await environmentsPage.verifyUpdateAvailable(
			packageDetail.updateEnvName,
			packageActions.packageName,
			packageDetail.updateInstalledVersion,
		);
		await environmentsPage.openUpdateDialog(
			packageActions.packageName,
			packageDetail.updateInstalledVersion,
			packageActions.packageVersion,
		);
		await environmentsPage.confirmUpdate();
		await environmentsPage.verifyPackageUpdated(
			packageActions.packageName,
			packageActions.packageVersion,
		);
	});

	test("verify a conflicting package preview shows the solver error and can be retried", async ({
		environmentsPage,
	}) => {
		await environmentsPage.selectAddPackageCandidate(
			environmentsData.seededEnvName,
			packageEdges.conflictPackage,
		);
		await environmentsPage.verifyAddPackagePreviewError();
	});

	test("verify a package can be updated from its row's Update… action", async ({
		environmentsPage,
	}) => {
		await environmentsPage.openEnvironment(packageEdges.rowUpdateEnvName);
		await environmentsPage.openRowUpdateDialog(
			packageActions.packageName,
			packageDetail.updateInstalledVersion,
			packageActions.packageVersion,
		);
		await environmentsPage.confirmUpdate();
		await environmentsPage.verifyPackageUpdated(
			packageActions.packageName,
			packageActions.packageVersion,
		);
	});

	test("verify an up-to-date package disables its row Update… action", async ({
		environmentsPage,
	}) => {
		await environmentsPage.openEnvironment(packageDetail.envName);
		await environmentsPage.verifyRowUpdateDisabled(packageActions.packageName);
	});

	test("verify the updatable-only filter hides packages without updates", async ({
		environmentsPage,
	}) => {
		await environmentsPage.openEnvironment(packageEdges.filterUpgradableEnvName);
		await environmentsPage.filterPackagesWithUpdates(
			packageActions.packageName,
			packageEdges.filterNonUpgradableName,
		);
	});
});
