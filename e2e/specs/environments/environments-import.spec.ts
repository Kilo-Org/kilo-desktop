import { test } from "../../fixtures/environments.js";
import {
	environmentsData,
	importEnvironmentYaml,
	uniqueEnvironmentName,
} from "../../testdata/environments.js";
import { CONDA_ENVIRONMENTS_SECTION } from "../../testdata/settings.js";

const { importFlow } = environmentsData;

test.describe("Conda Environments import", () => {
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
		await environmentsPage.dismissImportDialogIfOpen();
		await environmentsPage.dismissImportFailureToastIfVisible(importFlow.fileName);
		await settingsPage.returnToAppIfOpen();
	});

	test("verify the import dialog opens with the file drop zone", async ({ environmentsPage }) => {
		await environmentsPage.openImportDialog();
		await environmentsPage.cancelImportDialog();
	});

	test("verify Browse selects a YAML file and previews its contents", async ({
		environmentsPage,
		importFiles,
	}) => {
		const name = uniqueEnvironmentName(importFlow.envNamePrefix);
		const file = await importFiles.write(importFlow.fileName, importEnvironmentYaml(name));

		await environmentsPage.openImportDialog();
		await environmentsPage.browseImportFile(file.path);
		await environmentsPage.verifyImportFileSelected({
			fileName: file.fileName,
			name,
			yaml: file.content,
		});
		await environmentsPage.cancelImportDialog();
	});

	test("verify importing an environment file creates and lists the environment", async ({
		environmentsPage,
		importFiles,
	}) => {
		const name = uniqueEnvironmentName(importFlow.envNamePrefix);
		const file = await importFiles.write(importFlow.fileName, importEnvironmentYaml(name));

		await environmentsPage.openImportDialog();
		await environmentsPage.browseImportFile(file.path);
		await environmentsPage.verifyImportName(name);
		await environmentsPage.submitImport();
		await environmentsPage.verifyImportSucceeded(name);
	});

	test("verify a name override replaces the name from the file", async ({
		environmentsPage,
		importFiles,
	}) => {
		const fileEnvName = uniqueEnvironmentName(importFlow.envNamePrefix);
		const overrideName = uniqueEnvironmentName(importFlow.overrideNamePrefix);
		const file = await importFiles.write(
			importFlow.yamlFileName,
			importEnvironmentYaml(fileEnvName),
		);

		await environmentsPage.openImportDialog();
		await environmentsPage.browseImportFile(file.path);
		await environmentsPage.verifyImportName(fileEnvName);
		await environmentsPage.setImportName(overrideName);
		await environmentsPage.submitImport();
		await environmentsPage.verifyImportSucceeded(overrideName);
		await environmentsPage.verifyEnvironmentHiddenByName(fileEnvName);
	});

	test("verify an invalid name override is rejected", async ({ environmentsPage, importFiles }) => {
		const name = uniqueEnvironmentName(importFlow.envNamePrefix);
		const file = await importFiles.write(importFlow.fileName, importEnvironmentYaml(name));

		await environmentsPage.openImportDialog();
		await environmentsPage.browseImportFile(file.path);
		await environmentsPage.verifyImportName(name);
		await environmentsPage.setImportName(importFlow.invalidName);
		await environmentsPage.submitImport();
		await environmentsPage.verifyImportValidationError(importFlow.invalidNameMessage);
		await environmentsPage.cancelImportDialog();
		await environmentsPage.verifyEnvironmentHiddenByName(name);
	});

	test("verify removing the selected file returns to the drop zone", async ({
		environmentsPage,
		importFiles,
	}) => {
		const name = uniqueEnvironmentName(importFlow.envNamePrefix);
		const file = await importFiles.write(importFlow.fileName, importEnvironmentYaml(name));

		await environmentsPage.openImportDialog();
		await environmentsPage.browseImportFile(file.path);
		await environmentsPage.verifyImportName(name);
		await environmentsPage.removeImportFile();
		await environmentsPage.cancelImportDialog();
	});

	test("verify a cancelled file picker leaves the drop zone ready", async ({
		environmentsPage,
	}) => {
		await environmentsPage.openImportDialog();
		await environmentsPage.browseImportFile(null);
		await environmentsPage.verifyImportDropzone();
		await environmentsPage.cancelImportDialog();
	});

	test("verify a non-YAML file is rejected", async ({ environmentsPage, importFiles }) => {
		const file = await importFiles.write(importFlow.invalidFileName, "not an environment file\n");

		await environmentsPage.openImportDialog();
		await environmentsPage.browseImportFile(file.path);
		await environmentsPage.verifyImportValidationError(importFlow.readFailureMessage);
		await environmentsPage.verifyImportDropzone();
		await environmentsPage.cancelImportDialog();
	});

	test("verify cancelling the dialog closes it without importing", async ({
		environmentsPage,
		importFiles,
	}) => {
		const name = uniqueEnvironmentName(importFlow.envNamePrefix);
		const file = await importFiles.write(importFlow.fileName, importEnvironmentYaml(name));

		await environmentsPage.openImportDialog();
		await environmentsPage.browseImportFile(file.path);
		await environmentsPage.verifyImportName(name);
		await environmentsPage.cancelImportDialog();
		await environmentsPage.verifyEnvironmentHiddenByName(name);
	});

	test("verify a failed import keeps the dialog open and a retry succeeds", async ({
		environmentsPage,
		importFiles,
	}) => {
		const name = uniqueEnvironmentName(importFlow.envNamePrefix);
		const file = await importFiles.write(importFlow.fileName, importEnvironmentYaml());

		await environmentsPage.openImportDialog();
		await environmentsPage.browseImportFile(file.path);
		await environmentsPage.submitImport();
		await environmentsPage.verifyImportFailed(file.fileName);
		await environmentsPage.setImportName(name);
		await environmentsPage.submitImport();
		await environmentsPage.verifyImportSucceeded(name);
	});
});
