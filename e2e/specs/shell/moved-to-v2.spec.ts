import { test } from "../../fixtures/shell/moved-to-v2.js";
import { movedToV2Data } from "../../testdata/shell/moved-to-v2.js";

// The fake Kilo v1 CLI is a POSIX shell script; execa can't run it on Windows.
test.skip(process.platform === "win32", "The fake Kilo CLI is a shell script");

test.describe("Kilo moved to Kilo v2 dialog", () => {
	test("blocks the window and opens the restore steps", async ({ appShellPage, movedToV2Page }) => {
		await appShellPage.verifyShellIsLoaded();
		await movedToV2Page.verifyDialog(
			{
				title: movedToV2Data.title,
				description: movedToV2Data.description,
				restoreLabel: movedToV2Data.restoreLabel,
			},
			movedToV2Data.dialogTimeoutMs,
		);
		await movedToV2Page.openRestoreSteps();
		await movedToV2Page.verifyOpenedUrl(movedToV2Data.restoreUrl);
	});
});
