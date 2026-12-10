/**
 * The side menu's negative scenarios. Each title is unique across the
 * scenarios and none contains another, because row locators match titles by
 * substring and every test in a block shares one app.
 */
export const sessionNegativeData = {
	duplicate: { kept: "Duplicate kept title", renamed: "Duplicate renamed one" },
	lastSession: "Only remaining session",
	mixed: { archived: "Mixed archived row", active: "Mixed active row" },
	removedWorkspace: {
		inside: "Held by a removed workspace",
		loose: "Outside the removed workspace",
	},
	searchNoMatch: "zz-no-workspace-matches-this-9f2c",
	working: {
		/** The chat-completions stub holds the reply for any prompt carrying this. */
		holdMarker: "SIDEMENU-WORKING-HOLD-5e1a",
		prompt: "SIDEMENU-WORKING-HOLD-5e1a keep working until the test is done",
		title: "Sidemenu working session",
		idle: "Idle beside a working one",
	},
} as const;

/** Markers the chat-completions stub holds open, keeping their chats working. */
export const sessionNegativeStubHolds: readonly string[] = [sessionNegativeData.working.holdMarker];
