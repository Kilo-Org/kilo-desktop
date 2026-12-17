/** The chrome controls spec's stub exchange: reply and chat title keyed on `promptMarker`. */
export const chatChromeControlsData = {
	promptMarker: "CHAT-CHROME-1c7e",
	prompt:
		"CHAT-CHROME-1c7e Check the controls around this active chat. This first message is long " +
		"on purpose, over two hundred characters, so Kilo names the chat right away instead of " +
		"waiting for a follow-up before asking the title agent for a name.",
	reply: "The chat chrome controls are all in place.",
	title: "Chat chrome controls",
	agentKindId: "kilo.chat/agent",
	secondTabTitle: "Agent 2",
	domainMapTitle: "Domain Map",
} as const;
export const chatChromeStubReplies: Record<string, string> = {
	[chatChromeControlsData.promptMarker]: chatChromeControlsData.reply,
};
export const chatChromeStubTitles: Record<string, string> = {
	[chatChromeControlsData.promptMarker]: chatChromeControlsData.title,
};
