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

export const chatBusyQueueStubHolds: readonly string[] = [chatBusyQueueData.held.marker];

export const chatBusyQueueStubReplies: Record<string, string> = {
	[chatBusyQueueData.followUp.marker]: chatBusyQueueData.followUp.reply,
};

export const chatBusyQueueStubTitles: Record<string, string> = {
	[chatBusyQueueData.followUp.marker]: chatBusyQueueData.title,
};
