/**
 * The busy-queue spec's held turn and queued follow-up with the mock
 * chat-completions stub: the hold marker keeps the turn's stream open, and
 * the follow-up marker resolves its own reply and title.
 */
export const chatBusyQueueData = {
	held: {
		marker: "CHAT-BUSY-QUEUE-HOLD-5d8a",
		prompt: "CHAT-BUSY-QUEUE-HOLD-5d8a keep working until the turn is stopped",
	},
	followUp: {
		marker: "CHAT-BUSY-QUEUE-FOLLOW-7e2c",
		prompt: "CHAT-BUSY-QUEUE-FOLLOW-7e2c queued while the assistant is busy",
		reply: "Hello from the queued follow-up.",
	},
	title: "Busy queue chat",
} as const;

/** Markers whose reply stream never finishes, keeping their chat working. */
export const chatBusyQueueStubHolds: readonly string[] = [chatBusyQueueData.held.marker];

/** Canned stub replies keyed by a unique typed-message marker. */
export const chatBusyQueueStubReplies: Record<string, string> = {
	[chatBusyQueueData.followUp.marker]: chatBusyQueueData.followUp.reply,
};

/** Canned chat titles keyed by `promptMarker`, for Kilo's title requests. */
export const chatBusyQueueStubTitles: Record<string, string> = {
	[chatBusyQueueData.followUp.marker]: chatBusyQueueData.title,
};
