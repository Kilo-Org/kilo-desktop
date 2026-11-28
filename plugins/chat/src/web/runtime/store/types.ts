import type { FormInfo, PermissionRequest, SessionInfo } from "@kilocode/client";

import type { Transcript } from "./kilo-transcript";

export type { Transcript } from "./kilo-transcript";

export type LoadState =
	| { readonly type: "idle" }
	| { readonly type: "loading" }
	| { readonly type: "ready" }
	| { readonly type: "error"; readonly error: unknown };

export type RunState =
	| { readonly type: "idle" }
	| { readonly type: "streaming" }
	| { readonly type: "cancelling" }
	| { readonly type: "reverting" }
	| { readonly type: "error"; readonly error: unknown };

/**
 * Whether the server holds messages older than those loaded: a session opens
 * on its newest page, and older pages load when asked for (`loadMore`).
 */
export type OlderHistory =
	| { readonly type: "complete" }
	| { readonly type: "available"; readonly cursor: string }
	| { readonly type: "loading"; readonly cursor: string }
	| { readonly type: "failed"; readonly cursor: string; readonly error: unknown };

/** A permission reply (v2 `PermissionReplyInput.decision`). */
export type PermissionReply = "once" | "always" | "reject";

/** A question form's answer: the chosen labels per question, in the form's order. */
export type QuestionAnswer = readonly string[];

/** What a session waits on, and how the person answered what it asked before. */
export interface SessionInteractions {
	readonly permissions: {
		readonly pending: Readonly<Record<string, PermissionRequest>>;
		readonly resolved: Readonly<
			Record<
				string,
				{
					readonly request: PermissionRequest;
					readonly reply: PermissionReply;
					readonly respondedAt: number;
				}
			>
		>;
	};
	/** The question tool's forms (`metadata.kind: "question"`). */
	readonly questions: {
		readonly pending: Readonly<Record<string, FormInfo>>;
		readonly answered: Readonly<
			Record<
				string,
				{
					readonly request: FormInfo;
					readonly answers: readonly QuestionAnswer[];
					readonly respondedAt: number;
				}
			>
		>;
		readonly rejected: Readonly<
			Record<string, { readonly request: FormInfo; readonly rejectedAt: number }>
		>;
	};
}

/** A file sent with a prompt, by URL (a data URL for inline content). */
export interface PromptFilePart {
	readonly type: "file";
	readonly url: string;
	readonly mime: string;
	readonly filename?: string | undefined;
}

/** A part of a prompt as the composer sends it: its text, or one of its files. */
export type PromptMessagePart = { readonly type: "text"; readonly text: string } | PromptFilePart;

export type OutboxKind = "prompt" | "command" | "compaction";

/**
 * Something sent to a session that the server hasn't admitted yet, shown
 * meanwhile. A prompt is sent with its `clientId` as its message id, so the
 * server's message replaces it; a `/command` is admitted by the next prompt
 * its session's inbox takes (`session.command` takes no id); a compaction by
 * its inbox item.
 */
export interface OutboxEntry {
	readonly clientId: string;
	readonly sessionId: string;
	readonly kind: OutboxKind;
	readonly createdAt: number;
	readonly parts: readonly PromptMessagePart[];
	readonly status: "pending" | "failed";
	readonly error?: unknown;
}

export interface SessionStatus {
	readonly loadState: LoadState;
	/** Running per `session.active` and `session.execution.*`; v2 has no session status. */
	readonly running: boolean;
	readonly runState: RunState;
	readonly olderHistory: OlderHistory;
}

/** One Kilo v2 session as the window holds it. Never mutated: every change replaces it. */
export interface ChatSession {
	readonly sessionId: string;
	readonly info: SessionInfo | null;
	/**
	 * The loaded messages in transcript order, as `message.list` serves them:
	 * the newest page first, then the rest loaded in the background.
	 */
	readonly messages: Transcript;
	/**
	 * How many of the oldest `messages` the transcript doesn't show yet: they
	 * are shown a page at a time as the reader scrolls up (`loadMore`), while
	 * the conversation map covers them all. Always 0 or the index of a user
	 * message, so a turn is never split.
	 */
	readonly hiddenCount: number;
	/** Each message's position in `messages`. */
	readonly messageIndex: ReadonlyMap<string, number>;
	/** Replaced only when one of its fields changes. */
	readonly status: SessionStatus;
	readonly interactions: SessionInteractions;
	readonly outbox: readonly OutboxEntry[];
	/** The child sessions the shown messages' subagent calls run in, in transcript order. */
	readonly childSessionIds: readonly string[];
	/** The session whose subagent call runs this one. */
	readonly parentSessionId: string | undefined;
	readonly lastHistoryLoadAt?: number | undefined;
}

export interface PromptSendOptions {
	readonly model?: { readonly providerID: string; readonly modelID: string } | undefined;
	readonly agent?: string | undefined;
}

/** A prompt as handed to a `KiloPromptSender`. */
export interface PromptToSend {
	readonly sessionId: string;
	/** The id the server gives the prompt's message (`session.prompt` `id`). */
	readonly messageId: string;
	readonly parts: readonly PromptMessagePart[];
	readonly options: PromptSendOptions;
}

/**
 * How a prompt leaves: as a prompt (`session.prompt`, which returns once the
 * server admitted it) or a `/command` (`session.command`, which stays open
 * while the command runs).
 */
export type PromptDeparture = "prompt" | "command";

/**
 * Sends one prompt. `departed` is called as its request leaves, with how it
 * left: a session's next send waits for that, not for the request to settle.
 */
export type KiloPromptSender = (
	prompt: PromptToSend,
	departed: (kind: PromptDeparture) => void,
) => Promise<void>;
