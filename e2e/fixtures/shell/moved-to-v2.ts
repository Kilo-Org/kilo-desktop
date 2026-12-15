import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { ServerNoticePage } from "../../pages/shell/server-notice-page.js";
import { movedToV2Data } from "../../testdata/shell/moved-to-v2.js";
import { test as shellTest } from "../shell.js";

/** A stand-in for the Kilo v1 CLI on a computer that has moved to Kilo v2: it says so and exits 78. */
function fakeMovedCli(): string {
	const lines = movedToV2Data.cliOutput
		.map((line) => `'${line.replaceAll("'", "'\\''")}'`)
		.join(" ");
	return `#!/bin/sh\nprintf '%s\\n' ${lines} >&2\nexit ${movedToV2Data.exitCode}\n`;
}

/**
 * Its own app, launched with `KILO_CODE_CLI_PATH` (kilo.core's developer
 * override) pointing at the fake CLI, so no real Kilo data or marker file is
 * involved and the shared worker app keeps its real CLI.
 */
export const test = shellTest.extend<{ serverNoticePage: ServerNoticePage }>({
	appIsolationKey: "moved-to-v2",
	appLaunchEnv: [
		// oxlint-disable-next-line no-empty-pattern -- Playwright requires `{}` destructuring
		async ({}, use) => {
			const directory = await mkdtemp(path.join(os.tmpdir(), "kilo-e2e-moved-cli-"));
			const executable = path.join(directory, "kilo");
			await writeFile(executable, fakeMovedCli());
			await chmod(executable, 0o755);
			try {
				await use({ KILO_CODE_CLI_PATH: executable });
			} finally {
				await rm(directory, { recursive: true, force: true });
			}
		},
		{ scope: "worker" },
	],

	serverNoticePage: async ({ electronApp }, use) => {
		const page = new ServerNoticePage(electronApp);
		await page.stubBrowser();
		try {
			await use(page);
		} finally {
			await page.restoreBrowser();
		}
	},
});

export const { expect } = test;
