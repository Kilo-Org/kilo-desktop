import { test } from "../../fixtures/environments.js";
import { environmentsData, uniqueEnvironmentName } from "../../testdata/environments.js";

const { installLink, packageActions } = environmentsData;

test.describe("Conda Environments install links", () => {
	test.beforeEach(async ({ appShellPage }) => {
		await appShellPage.verifyShellIsLoaded();
	});

	test.afterEach(async ({ environmentsPage, settingsPage }) => {
		await environmentsPage.dismissImportErrorToastsIfVisible();
		await settingsPage.returnToAppIfOpen();
	});

	test("verify an install link opens its target list and can be cancelled", async ({
		environmentsPage,
	}) => {
		await environmentsPage.openInstallLink({
			packageName: packageActions.packageName,
			version: packageActions.packageVersion,
		});
		await environmentsPage.verifyInstallLinkTargetStep(
			`${packageActions.packageName}=${packageActions.packageVersion}`,
		);
		await environmentsPage.searchInstallLinkEnvironments(installLink.searchQuery);
		await environmentsPage.verifyInstallLinkEnvironmentFilter(
			installLink.envName,
			installLink.searchQuery,
		);
		await environmentsPage.cancelInstallLink();
	});

	test("verify an install link installs its package into a chosen environment", async ({
		environmentsPage,
	}) => {
		await environmentsPage.openInstallLink({
			packageName: packageActions.packageName,
			version: packageActions.packageVersion,
		});
		await environmentsPage.chooseInstallLinkEnvironment(
			installLink.envName,
			packageActions.packageName,
		);
		await environmentsPage.selectLocalPackageChannel();
		await environmentsPage.installPreselectedPackage(packageActions.packageName);
		await environmentsPage.verifyPackageInstalled(packageActions.packageName);
	});

	test("verify an invalid install link shows an error toast instead of the dialog", async ({
		environmentsPage,
	}) => {
		await environmentsPage.sendInstallLink({});
		await environmentsPage.verifyInvalidInstallLinkToast();
	});

	test("verify a newer install link replaces an open link flow", async ({ environmentsPage }) => {
		await environmentsPage.openInstallLink({
			packageName: packageActions.packageName,
			version: packageActions.packageVersion,
		});
		await environmentsPage.verifyInstallLinkTargetStep(
			`${packageActions.packageName}=${packageActions.packageVersion}`,
		);
		await environmentsPage.sendInstallLink({
			packageName: environmentsData.packageEdges.conflictPackage,
			version: environmentsData.packageEdges.conflictPackageVersion,
		});
		await environmentsPage.verifyInstallLinkTargetStep(
			`${environmentsData.packageEdges.conflictPackage}=${environmentsData.packageEdges.conflictPackageVersion}`,
		);
		await environmentsPage.cancelInstallLink();
	});

	test("verify an install link can create a new environment with its package", async ({
		environmentsPage,
	}) => {
		const name = uniqueEnvironmentName(installLink.createEnvNamePrefix);
		await environmentsPage.openInstallLink({
			packageName: packageActions.packageName,
			version: packageActions.packageVersion,
		});
		await environmentsPage.chooseInstallLinkNewEnvironment(packageActions.packageName);
		await environmentsPage.createEnvironment(name);
		await environmentsPage.closeCreateDialogFromInstallLink();
		await environmentsPage.verifyEnvironmentDetailHeading(name);
		await environmentsPage.verifyPackagesListed([packageActions.packageName]);
	});
});
