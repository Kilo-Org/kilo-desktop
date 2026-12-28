import { DesktopModePage } from "../pages/work-session-desktop/desktop-mode-page.js";
import { test as shellTest } from "./shell.js";

/** kilo.work-session-desktop smoke fixture. */
export const test = shellTest.extend<{
	desktopModePage: DesktopModePage;
}>({
	appIsolationKey: "work-session-desktop",
	// oxlint-disable-next-line no-empty-pattern -- Playwright requires `{}` destructuring
	desktopModePage: async ({}, use) => {
		await use(new DesktopModePage());
	},
});
