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
	title: "You've already started migrating to Kilo V2",
	description: "Update Kilo Desktop to continue with Kilo V2.",
	restoreLabel: "Restore your V1 backup",
	restoreUrl: "https://kilo.ai/docs/getting-started/restore-v1",
	/** The server daemon starts once the window shows; the fake CLI exits at once. */
	dialogTimeoutMs: 60_000,
} as const;
