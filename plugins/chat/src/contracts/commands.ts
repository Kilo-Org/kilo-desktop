/** kilo.chat's `kernel/command` keys. */
export const CHAT_COMMANDS = {
	/** Focuses the open work session's composer (opening its agent pane). */
	focusComposer: "kilo.chat/focus-composer",
	/** Shown in keyboard help only: the composer handles Enter (or the chosen ⌘/Ctrl+Enter) itself. */
	sendMessage: "kilo.chat/send-message",
	/** Shown in keyboard help only: the composer handles Shift+Enter (and Enter with ⌘/Ctrl+Enter to send) itself. */
	newLine: "kilo.chat/new-line",
	/** Shown in keyboard help only: the composer handles Shift+Tab itself. */
	cycleAgent: "kilo.chat/cycle-agent",
	/**
	 * Summarizes a chat to free up its context; run from the `/` menu
	 * (`/compact`), given its `ClientSlashCommandContext`.
	 */
	compact: "kilo.chat/compact",
} as const;

/** kilo.chat's `kernel/telemetry-event` ids. */
export const CHAT_TELEMETRY_EVENTS = {
	/** A fork from a user message was attempted: `{ success, midTurn }`. */
	chatForked: "chat-forked",
	/** The composer's Board button opened a chat's Swarm Board: `{ running }`. */
	swarmBoardOpened: "swarm-board-opened",
	/** The person cleared a Swarm Board: `{ outcome }`. */
	swarmBoardReset: "swarm-board-reset",
	/** The Swarm Board opened a worker's transcript. */
	swarmAgentOpened: "swarm-agent-opened",
	/** The Swarm Board stopped a background job. */
	swarmJobCancelled: "swarm-job-cancelled",
} as const;
