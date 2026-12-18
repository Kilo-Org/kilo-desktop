/** The response-actions spec's stub exchange: reply and chat title keyed on `promptMarker`. */
export const chatResponseActionsData = {
	promptMarker: "CHAT-RESP-ACTIONS-4e21",
	prompt:
		"CHAT-RESP-ACTIONS-4e21 Reply with a short, plain confirmation so I can check the buttons under your reply.",
	reply: "The reply is ready; the action buttons apply to this message.",
	moreMenuItem: "Export as Markdown",
} as const;
export const stubReplies: Record<string, string> = {
	[chatResponseActionsData.promptMarker]: chatResponseActionsData.reply,
};
