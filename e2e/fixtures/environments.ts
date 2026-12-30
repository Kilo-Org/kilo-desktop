import { mkdir, mkdtemp, realpath, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { EnvironmentsPage } from "../pages/environments/environments-page.js";
import { type CondaSandbox, environmentsData } from "../testdata/environments.js";
import { removePathAfterAppStops } from "./shell.js";
import { test as settingsTest } from "./shell/settings.js";

async function seedEnvironment(envsDir: string, name: string): Promise<void> {
	// conda treats any folder with `conda-meta/history` as an (empty) environment.
	const meta = path.join(envsDir, name, "conda-meta");
	await mkdir(meta, { recursive: true });
	await writeFile(path.join(meta, "history"), "");
}

async function seedPackage(
	envsDir: string,
	name: string,
	pkg: { name: string; version: string; channel: string },
): Promise<void> {
	const build = "h0";
	const fn = `${pkg.name}-${pkg.version}-${build}.conda`;
	await writeFile(
		path.join(envsDir, name, "conda-meta", `${pkg.name}-${pkg.version}-${build}.json`),
		JSON.stringify({
			name: pkg.name,
			version: pkg.version,
			build,
			build_number: 0,
			channel: pkg.channel,
			subdir: "noarch",
			fn,
			url: `https://repo.anaconda.com/pkgs/main/noarch/${fn}`,
			depends: [],
			files: [],
			paths_data: { paths_version: 1, paths: [] },
			link: { source: `/tmp/kilo-e2e-${pkg.name}-${pkg.version}`, type: 1 },
			requested_spec: pkg.name,
		}),
	);
}

async function seedPythonEnvironment(envsDir: string, name: string): Promise<void> {
	await seedEnvironment(envsDir, name);
	await seedPackage(envsDir, name, {
		name: "python",
		version: environmentsData.pythonVersion,
		channel: "defaults",
	});
}

async function createCondaSandbox(): Promise<CondaSandbox> {
	// The bridge reports realpaths (macOS temp dirs are /var → /private/var symlinks).
	const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "kilo-e2e-conda-")));
	removePathAfterAppStops(root);
	const envsDir = path.join(root, "envs");
	const sortEnvsDirs = [
		path.join(root, "sort-a"),
		path.join(root, "sort-b"),
		path.join(root, "sort-c"),
	] as const;
	await seedEnvironment(envsDir, environmentsData.seededEnvName);
	// A clone copies a prefix that already has conda-meta; cloning the empty seed keeps the clone
	// spec's setup filesystem-only rather than a bridge create, so it leaves room in the test budget.
	await seedEnvironment(envsDir, environmentsData.packageActions.cloneEnvName);
	await seedPythonEnvironment(envsDir, environmentsData.pythonEnvName);
	await seedEnvironment(envsDir, environmentsData.packageDetail.envName);
	for (const pkg of environmentsData.packageDetail.packages) {
		await seedPackage(envsDir, environmentsData.packageDetail.envName, pkg);
	}
	await seedEnvironment(envsDir, environmentsData.packageDetail.updateEnvName);
	await seedPackage(envsDir, environmentsData.packageDetail.updateEnvName, {
		name: environmentsData.packageActions.packageName,
		version: environmentsData.packageDetail.updateInstalledVersion,
		channel: "defaults",
	});
	await seedEnvironment(envsDir, environmentsData.packageDetail.bulkRemoveEnvName);
	for (const pkg of environmentsData.packageDetail.bulkRemovePackages) {
		await seedPackage(envsDir, environmentsData.packageDetail.bulkRemoveEnvName, pkg);
	}
	await seedEnvironment(envsDir, environmentsData.detailActions.cloneEnvName);
	await seedEnvironment(envsDir, environmentsData.detailActions.deleteEnvName);
	await seedEnvironment(envsDir, environmentsData.installLink.envName);
	await seedEnvironment(envsDir, environmentsData.packageEdges.rowUpdateEnvName);
	await seedPackage(envsDir, environmentsData.packageEdges.rowUpdateEnvName, {
		name: environmentsData.packageActions.packageName,
		version: environmentsData.packageDetail.updateInstalledVersion,
		channel: "defaults",
	});
	await seedEnvironment(envsDir, environmentsData.packageEdges.backupUpdateEnvName);
	await seedPackage(envsDir, environmentsData.packageEdges.backupUpdateEnvName, {
		name: environmentsData.packageActions.packageName,
		version: environmentsData.packageDetail.updateInstalledVersion,
		channel: "defaults",
	});
	await seedEnvironment(envsDir, environmentsData.packageEdges.filterUpgradableEnvName);
	await seedPackage(envsDir, environmentsData.packageEdges.filterUpgradableEnvName, {
		name: environmentsData.packageActions.packageName,
		version: environmentsData.packageDetail.updateInstalledVersion,
		channel: "defaults",
	});
	await seedPackage(envsDir, environmentsData.packageEdges.filterUpgradableEnvName, {
		name: environmentsData.packageEdges.filterNonUpgradableName,
		version: environmentsData.packageEdges.filterNonUpgradableVersion,
		channel: "defaults",
	});
	// One environment per directory: sorting by name (alpha, MIKE, zulu) and by
	// location (sort-a, sort-b, sort-c) then produce different orders. MIKE is
	// all caps to pin the sort's case handling.
	await seedEnvironment(sortEnvsDirs[0], environmentsData.sortEnvNames.zulu);
	await seedEnvironment(sortEnvsDirs[1], environmentsData.sortEnvNames.alpha);
	await seedEnvironment(sortEnvsDirs[2], environmentsData.sortEnvNames.mike);
	// Keep real operations hermetic: offline, no default packages, and the
	// vendored file:// channel holding the real package the add/remove flow installs.
	const channelUrl = new URL("../testdata/conda-channel", import.meta.url).href;
	const condarcPath = path.join(root, "condarc");
	await writeFile(
		condarcPath,
		[
			"offline: true",
			"create_default_packages: []",
			"channel_priority: strict",
			"default_channels: []",
			"channels:",
			`  - ${channelUrl}`,
			"",
		].join("\n"),
	);
	return {
		envsDir,
		pkgsDir: path.join(root, "pkgs"),
		condarcPath,
		sortEnvsDirs,
		channelUrl,
	};
}

type ImportFileWriter = {
	write: (
		fileName: string,
		content: string,
	) => Promise<{ path: string; fileName: string; content: string }>;
};

export const test = settingsTest.extend<
	{ environmentsPage: EnvironmentsPage; importFiles: ImportFileWriter },
	{ condaSandbox: CondaSandbox }
>({
	// Its own worker: the bundled conda bridge inherits these, so new environments land in the
	// sandbox and are never registered in the developer's `~/.conda/environments.txt`. HOME stays
	// intact — overriding it stops the Kilo server from starting, which leaves sign-in pending.
	appIsolationKey: "environments",
	condaSandbox: [
		// oxlint-disable-next-line no-empty-pattern -- Playwright requires `{}` destructuring
		async ({}, use) => {
			await use(await createCondaSandbox());
		},
		{ scope: "worker" },
	],
	appLaunchEnv: [
		async ({ condaSandbox }, use) => {
			await use({
				CONDA_ENVS_PATH: [condaSandbox.envsDir, ...condaSandbox.sortEnvsDirs].join(path.delimiter),
				CONDA_PKGS_DIRS: condaSandbox.pkgsDir,
				CONDA_REGISTER_ENVS: "false",
				CONDARC: condaSandbox.condarcPath,
			});
		},
		{ scope: "worker" },
	],
	// oxlint-disable-next-line no-empty-pattern -- Playwright requires `{}` destructuring
	importFiles: async ({}, use) => {
		// A real file the packaged app's main process reads and stages; its
		// canonical path avoids macOS's /var → /private/var symlink mismatch.
		const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), "kilo-e2e-import-")));
		removePathAfterAppStops(dir);
		await use({
			write: async (fileName, content) => {
				const filePath = path.join(dir, fileName);
				await writeFile(filePath, content);
				return { path: filePath, fileName, content };
			},
		});
	},
	environmentsPage: async ({ condaSandbox, electronApp }, use) => {
		const page = new EnvironmentsPage(condaSandbox, electronApp);
		try {
			await use(page);
		} finally {
			await page.restoreNativeFilePicker();
		}
	},
});

export const { expect } = test;
