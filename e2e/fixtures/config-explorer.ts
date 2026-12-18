import { ConfigExplorerPage } from "../pages/config-explorer/config-explorer-page.js";
import { test as shellTest } from "./shell.js";

/** kilo.config-explorer, in the shared app (the e2e build forces the `developer` flag on). */
export const test = shellTest.extend<{ configExplorerPage: ConfigExplorerPage }>({
	// oxlint-disable-next-line no-empty-pattern -- Playwright requires `{}` destructuring
	configExplorerPage: async ({}, use) => {
		await use(new ConfigExplorerPage());
	},
});

export const { expect } = test;
