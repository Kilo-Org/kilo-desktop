/** The follow-up-failure spec's stub exchange: a finished first turn, a rejected follow-up, and a recovery turn. */
export const chatFollowUpFailureData = {
	first: {
		marker: "CHAT-FOLLOWUP-FAIL-1-8b3e",
		// Over 200 characters: Kilo names a chat after its first message only when
		// that message is substantial (`MIN_CHARS` in the CLI's session/title.ts).
		prompt:
			"CHAT-FOLLOWUP-FAIL-1-8b3e Say hello so the chat opens with a finished turn. This opening message is long on purpose so that Kilo names the chat right away from it, instead of waiting for a later message before asking its title agent for a title.",
		reply: "Hello from the successful first turn.",
	},
	failing: {
		marker: "CHAT-FOLLOWUP-FAIL-2-7c1a",
		prompt: "CHAT-FOLLOWUP-FAIL-2-7c1a This follow-up is rejected by the stub.",
		errorMessage: "E2E follow-up refusal 7c1a",
	},
	recovery: {
		marker: "CHAT-FOLLOWUP-FAIL-3-4d9f",
		prompt: "CHAT-FOLLOWUP-FAIL-3-4d9f This follow-up recovers after the failure.",
		reply: "Recovered after the failed follow-up.",
	},
	title: "Follow-up failure chat",
} as const;

export const chatFollowUpFailureStubReplies: Record<string, string> = {
	[chatFollowUpFailureData.first.marker]: chatFollowUpFailureData.first.reply,
	[chatFollowUpFailureData.recovery.marker]: chatFollowUpFailureData.recovery.reply,
};

export const chatFollowUpFailureStubErrors: Record<string, { status: number; message: string }> = {
	[chatFollowUpFailureData.failing.marker]: {
		status: 400,
		message: chatFollowUpFailureData.failing.errorMessage,
	},
};

export const chatFollowUpFailureStubTitles: Record<string, string> = {
	[chatFollowUpFailureData.first.marker]: chatFollowUpFailureData.title,
};
