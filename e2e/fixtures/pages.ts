import { PagesDiagnosticsPage } from "../pages/pages/pages-page.js";
import { test as shellTest } from "./shell.js";

/** kilo.pages smoke fixture in the shared Electron app. */
export const test = shellTest.extend<{ pagesDiagnosticsPage: PagesDiagnosticsPage }>({
	// oxlint-disable-next-line no-empty-pattern -- Playwright requires `{}` destructuring
	pagesDiagnosticsPage: async ({}, use) => {
		await use(new PagesDiagnosticsPage());
	},
});

export const { expect } = test;
