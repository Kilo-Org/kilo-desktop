import { HomePage } from "../pages/home/home-page.js";
import { test as shellTest } from "./shell.js";

export const test = shellTest.extend<{ homePage: HomePage }>({
	// oxlint-disable-next-line no-empty-pattern -- Playwright requires `{}` destructuring
	homePage: async ({}, use) => {
		await use(new HomePage());
	},
});
