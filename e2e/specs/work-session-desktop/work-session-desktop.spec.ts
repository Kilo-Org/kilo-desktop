import { test } from "../../fixtures/work-session-desktop.js";

test.describe("Work Session Desktop @smoke", () => {
	test("toggles into floating desktop mode from the session header and back to tiles", async ({
		appShellPage,
		desktopModePage,
	}) => {
		await appShellPage.verifyShellIsLoaded();
		await desktopModePage.openSessionWithPane();
		await desktopModePage.enterDesktopMode();
		await desktopModePage.exitDesktopMode();
	});
});
