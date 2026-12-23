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
	/** Enters Focus on the active reply or plan, or exits it (⌘⇧F). */
	toggleFocus: "kilo.chat/toggle-focus",
	/** Shown in keyboard help only: Focus handles Escape itself. */
	exitFocus: "kilo.chat/exit-focus",
	/** Shown in keyboard help only: Focus handles ↑ ↓ itself. */
	focusMove: "kilo.chat/focus-move",
} as const;

/** kilo.chat's `kernel/telemetry-event` ids. */
export const CHAT_TELEMETRY_EVENTS = {
	/** A fork from a user message was attempted: `{ success, midTurn }`. */
	chatForked: "chat-forked",
	// Reading Mode's events; their fields are typed in web/reading/reading-telemetry.ts.
	focusEntered: "focus-entered",
	focusExited: "focus-exited",
	focusEntryFailed: "focus-entry-failed",
	readingControlOpened: "reading-control-opened",
	readingSettingChanged: "reading-setting-changed",
	focusRoundTrip: "focus-round-trip",
	focusExcerptUsedInPrompt: "focus-excerpt-used-in-prompt",
	savedItemAdded: "saved-item-added",
	savedItemRemoved: "saved-item-removed",
	savedToastAction: "saved-toast-action",
	selectionMenuUsed: "selection-menu-used",
	savedActionFailed: "saved-action-failed",
	/**
	 * The "No files were changed" note was shown on a chat-only model's turn:
	 * `{ agent, chatOnlyModel, reason }`. Never carries message text.
	 */
	unverifiedCompletionShown: "unverified-completion-shown",
	/**
	 * A model with tools claimed finished work, with nothing shown to the
	 * person: `{ agent, localModel, didWork, earlierWork }`. Every such claim is
	 * sent, so those with `didWork: false` can be read as a rate. `localModel`
	 * means Desktop's own model server; `earlierWork` marks a claim that may
	 * describe an earlier turn. Subagents' claims aren't counted. Never carries
	 * message text.
	 */
	completionClaimed: "completion-claimed",
} as const;
