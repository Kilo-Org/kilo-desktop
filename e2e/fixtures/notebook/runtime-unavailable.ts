import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { removePathAfterAppStops } from "../shell.js";
import { test as notebookTest } from "../notebook.js";

/**
 * The notebook worker app pointed at a runtime endpoint nothing listens on.
 * An explicit `RUNTIMED_SOCKET_PATH` is attach-only — the app must not spawn
 * its own daemon — so the pane reports the runtime as unavailable.
 */
export const test = notebookTest.extend({
	appIsolationKey: "notebook-runtime-unavailable",
	appLaunchEnv: [
		// oxlint-disable-next-line no-empty-pattern -- Playwright requires `{}` destructuring
		async ({}, use) => {
			const directory = await mkdtemp(path.join(os.tmpdir(), "kilo-e2e-notebook-runtime-"));
			removePathAfterAppStops(directory);
			await use({ RUNTIMED_SOCKET_PATH: path.join(directory, "missing-runtimed.sock") });
		},
		{ scope: "worker" },
	],
});
