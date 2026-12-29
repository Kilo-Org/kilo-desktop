/** The model-switch spec's two exchanges; each marker resolves its own reply and the first resolves the chat's title. */
export const chatModelSwitchData = {
	first: {
		marker: "CHAT-MODEL-SWITCH-1-3b7e",
		// Over 200 characters so Kilo asks its title agent for a chat name after the first turn.
		prompt:
			"CHAT-MODEL-SWITCH-1-3b7e Answer with the alpha model. This opening message is deliberately long enough for Kilo to name the chat right away instead of waiting for a later message before asking its title agent.",
		reply: "Hello from the alpha model turn.",
	},
	second: {
		marker: "CHAT-MODEL-SWITCH-2-8c4a",
		prompt: "CHAT-MODEL-SWITCH-2-8c4a Follow up with the beta model.",
		reply: "The beta model answered the follow-up.",
	},
	title: "Model switch chat",
} as const;

export const chatModelSwitchStubReplies: Record<string, string> = {
	[chatModelSwitchData.first.marker]: chatModelSwitchData.first.reply,
	[chatModelSwitchData.second.marker]: chatModelSwitchData.second.reply,
};

export const chatModelSwitchStubTitles: Record<string, string> = {
	[chatModelSwitchData.first.marker]: chatModelSwitchData.title,
};
