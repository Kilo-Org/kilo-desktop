import { test } from "../../fixtures/shell/moved-to-v2.js";
import { movedToV2Data } from "../../testdata/shell/moved-to-v2.js";

// The fake Kilo v1 CLI is a POSIX shell script; execa can't run it on Windows.
test.skip(process.platform === "win32", "The fake Kilo CLI is a shell script");

test.describe("Kilo server notice: moved to Kilo v2", () => {
	test("says this computer has moved to Kilo v2, shows the CLI's backup folder and opens the restore steps", async ({
		appShellPage,
		serverNoticePage,
	}) => {
		await appShellPage.verifyShellIsLoaded();
		await serverNoticePage.verifyNotice(
			movedToV2Data.noticeId,
			{
				title: movedToV2Data.title,
				description: movedToV2Data.description,
				actionLabel: movedToV2Data.actionLabel,
			},
			movedToV2Data.noticeTimeoutMs,
		);
		await serverNoticePage.verifyDetailContains(movedToV2Data.noticeId, movedToV2Data.backupFolder);
		await serverNoticePage.runAction(movedToV2Data.noticeId);
		await serverNoticePage.verifyOpenedUrl(movedToV2Data.restoreUrl);
	});
});
