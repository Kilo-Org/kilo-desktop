/** The Kilo v1 CLI's stderr when this computer has moved to Kilo v2 (lane v1, step 14). */
const backupFolder = "/Users/e2e/.local/share/kilo-legacy-v1";

export const movedToV2Data = {
	exitCode: 78,
	backupFolder,
	cliOutput: [
		"You've moved to v2, please update",
		"To go back to Kilo v1, follow the restore steps: https://kilo.ai/docs/getting-started/restore-v1",
		`Your Kilo v1 backup folder: ${backupFolder}`,
	],
	noticeId: "kilo.shell/server-failure",
	title: "You've moved to v2, please update",
	description:
		"This computer has moved to Kilo v2, and this version of Kilo Desktop still runs Kilo v1. To go back to Kilo v1, follow the restore steps.",
	actionLabel: "Open restore steps",
	restoreUrl: "https://kilo.ai/docs/getting-started/restore-v1",
	/** The server daemon starts once the window shows; the fake CLI exits at once. */
	noticeTimeoutMs: 60_000,
} as const;
