/** The invalid-sends spec's stub exchanges: a finished turn before a whitespace draft, and one double-Enter prompt. */
export const chatInvalidSendsData = {
	whitespace: "  \n\t\n   ",
	selectedTurn: {
		marker: "CHAT-INVALID-SENDS-1-4a7f",
		prompt: "CHAT-INVALID-SENDS-1-4a7f Say hello so the chat has a completed turn.",
		reply: "Hello from the completed turn.",
	},
	validDraft: {
		marker: "CHAT-INVALID-SENDS-2-9e3c",
		prompt: "CHAT-INVALID-SENDS-2-9e3c This draft replaces the whitespace.",
		reply: "Hello from the follow-up after whitespace.",
	},
	duplicate: {
		marker: "CHAT-INVALID-SENDS-3-c5d8",
		// Over 200 characters: Kilo names a chat after its first message only when
		// that message is substantial (`MIN_CHARS` in the CLI's session/title.ts).
		prompt:
			"CHAT-INVALID-SENDS-3-c5d8 Answer once. This first message is long on purpose so Kilo names the chat from it right away, instead of waiting for a later message before asking its title agent for a title.",
		reply: "One reply for the double Enter.",
	},
	title: "Invalid sends chat",
} as const;

export const chatInvalidSendsStubReplies: Record<string, string> = {
	[chatInvalidSendsData.selectedTurn.marker]: chatInvalidSendsData.selectedTurn.reply,
	[chatInvalidSendsData.validDraft.marker]: chatInvalidSendsData.validDraft.reply,
	[chatInvalidSendsData.duplicate.marker]: chatInvalidSendsData.duplicate.reply,
};

export const chatInvalidSendsStubTitles: Record<string, string> = {
	[chatInvalidSendsData.duplicate.marker]: chatInvalidSendsData.title,
};

/** Markers whose reply the stub holds at its gate until the spec releases it. */
export const chatInvalidSendsStubGates: readonly string[] = [chatInvalidSendsData.duplicate.marker];
