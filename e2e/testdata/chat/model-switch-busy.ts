/** The model-switch-busy spec's gated Alpha turn and Beta follow-up. */
export const chatModelSwitchBusyData = {
	gated: {
		marker: "CHAT-MODEL-SWITCH-BUSY-1-9a4d",
		// Over 200 characters so Kilo names the chat after the first turn.
		prompt:
			"CHAT-MODEL-SWITCH-BUSY-1-9a4d Answer with the alpha model while the stream is held. This opening message is deliberately long enough for Kilo to name the chat right away instead of waiting for a later message before asking its title agent.",
		reply: "Hello from the gated alpha turn.",
	},
	followUp: {
		marker: "CHAT-MODEL-SWITCH-BUSY-2-4c7e",
		prompt: "CHAT-MODEL-SWITCH-BUSY-2-4c7e Follow up with the beta model.",
		reply: "The beta model answered the follow-up.",
	},
	title: "Model switch busy chat",
} as const;

export const chatModelSwitchBusyStubGates: readonly string[] = [
	chatModelSwitchBusyData.gated.marker,
];

export const chatModelSwitchBusyStubReplies: Record<string, string> = {
	[chatModelSwitchBusyData.gated.marker]: chatModelSwitchBusyData.gated.reply,
	[chatModelSwitchBusyData.followUp.marker]: chatModelSwitchBusyData.followUp.reply,
};

export const chatModelSwitchBusyStubTitles: Record<string, string> = {
	[chatModelSwitchBusyData.gated.marker]: chatModelSwitchBusyData.title,
};
