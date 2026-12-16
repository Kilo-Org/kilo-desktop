/**
 * The active-chat layout spec's one exchange with the mock chat-completions
 * stub: the stub keys its reply and the title it feeds Kilo's title agent on
 * `promptMarker`. The prompt clears the CLI's 200-character title threshold so
 * the session is named from this first message.
 */
export const chatActiveLayoutData = {
	promptMarker: "ACTIVE-LAYOUT-6c2e",
	prompt:
		"ACTIVE-LAYOUT-6c2e Describe the active chat layout. This message is long enough, over " +
		"two hundred characters in total, so Kilo names the chat from this first message instead " +
		"of waiting for a follow-up before it asks the title agent for a name.",
	reply: "The transcript, composer dock and footer are in place.",
	title: "Active chat layout",
} as const;

/** Canned stub replies keyed by `promptMarker`. */
export const chatActiveLayoutStubReplies: Record<string, string> = {
	[chatActiveLayoutData.promptMarker]: chatActiveLayoutData.reply,
};

/** Canned chat titles keyed by `promptMarker`, for Kilo's title requests. */
export const chatActiveLayoutStubTitles: Record<string, string> = {
	[chatActiveLayoutData.promptMarker]: chatActiveLayoutData.title,
};
