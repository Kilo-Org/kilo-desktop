/** The multi-turn spec's three exchanges; each marker resolves its own reply and the first resolves the chat's title. */
export const chatMultiTurnData = {
	first: {
		marker: "CHAT-MULTI-TURN-1-6f2a",
		// Over 200 characters: Kilo names a chat after its first message only when
		// that message is substantial (`MIN_CHARS` in the CLI's session/title.ts).
		prompt:
			"CHAT-MULTI-TURN-1-6f2a Say hello in one line. This opening message is long on purpose so that Kilo has enough to go on to name the chat right away, instead of waiting for a later message before asking its title agent for a title.",
		reply: "Hello from the first stub turn.",
	},
	second: {
		marker: "CHAT-MULTI-TURN-2-9c4b",
		prompt: "CHAT-MULTI-TURN-2-9c4b Follow up with the second stub turn.",
		reply: "The second stub turn is here.",
	},
	third: {
		marker: "CHAT-MULTI-TURN-3-e7d5",
		prompt: "CHAT-MULTI-TURN-3-e7d5 Give the third stub turn.",
		reply: "The third stub turn closes the chat.",
	},
	title: "Multi-turn chat",
} as const;

export const chatMultiTurnStubReplies: Record<string, string> = {
	[chatMultiTurnData.first.marker]: chatMultiTurnData.first.reply,
	[chatMultiTurnData.second.marker]: chatMultiTurnData.second.reply,
	[chatMultiTurnData.third.marker]: chatMultiTurnData.third.reply,
};

export const chatMultiTurnStubTitles: Record<string, string> = {
	[chatMultiTurnData.first.marker]: chatMultiTurnData.title,
};
