import { mkdtemp, realpath } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { removePathAfterAppStops } from "../shell.js";
import { test as notebookTest } from "../notebook.js";

/**
 * The notebook worker app pointed at a runtime endpoint nothing listens on.
 * An explicit `RUNTIMED_SOCKET_PATH` is attach-only — the app must not spawn
 * its own daemon — so the pane reports the runtime as unavailable.
 */
export const test = notebookTest.extend<object, { runtimeSocketPath: string }>({
	appIsolationKey: "notebook-runtime-unavailable",
	runtimeSocketPath: [
		// oxlint-disable-next-line no-empty-pattern -- Playwright requires `{}` destructuring
		async ({}, use) => {
			// Short names: a Unix socket path cannot exceed the OS sun_path limit
			// (~104 bytes on macOS, where a temp directory alone can be ~48).
			// os.tmpdir() can carry a symlink there, so resolve it first.
			const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), "kilo-nb-")));
			removePathAfterAppStops(directory);
			const socket =
				process.platform === "win32"
					? `\\\\.\\pipe\\${path.basename(directory)}`
					: path.join(directory, "rt.sock");
			await use(socket);
		},
		{ scope: "worker" },
	],
	appLaunchEnv: [
		async ({ runtimeSocketPath }, use) => {
			await use({ RUNTIMED_SOCKET_PATH: runtimeSocketPath });
		},
		{ scope: "worker" },
	],
});
