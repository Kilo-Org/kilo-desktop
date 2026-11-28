import type {
	AppendMessage,
	AssistantRuntime,
	AttachmentAdapter,
	DictationAdapter,
	ExternalStoreSharedOptions,
	FeedbackAdapter,
	RealtimeVoiceAdapter,
	SpeechSynthesisAdapter,
	ThreadMessageLike,
	ThreadUserMessagePart,
} from "@assistant-ui/react";
import type {
	FormInfo,
	OpenCodeClient,
	PermissionRequest,
	SessionInfo,
	SessionMessageInfo,
} from "@kilocode/client";
import type {
	OpenCodeMessageQueueController,
	OpenCodeMessageQueueControls,
	OpenCodeMessageQueueOptions,
} from "./openCodeMessageQueue";

export type {
	FormInfo,
	ModelRef,
	OpenCodeClient,
	PermissionRequest,
	SessionInfo,
	SessionMessageAssistant,
	SessionMessageAssistantReasoning,
	SessionMessageAssistantText,
	SessionMessageAssistantTool,
	SessionMessageInfo,
	SessionMessageUser,
	ToolContent,
} from "@kilocode/client";
/** A session's messages in transcript order, as `message.list` serves them. */
export type Transcript = readonly SessionMessageInfo[];

/** A permission reply (v2 `PermissionReplyInput.decision`). */
export type OpenCodePermissionResponse = "once" | "always" | "reject";

/** A question form's answer: the chosen labels per question, in the form's order. */
export type QuestionAnswer = readonly string[];

/** A prompt shown in the thread before the server admits it. */
export type PendingUserMessage = {
	/** Also the id the prompt is sent with, so its server message replaces it. */
	clientId: string;
	sessionId: string;
	createdAt: number;
	parts: readonly ThreadUserMessagePart[];
	status: "pending" | "failed";
	error?: unknown;
};

export type OpenCodeLoadState =
	| { type: "idle" }
	| { type: "loading" }
	| { type: "ready" }
	| { type: "error"; error: unknown };

export type OpenCodeRunState =
	| { type: "idle" }
	| { type: "streaming" }
	| { type: "cancelling" }
	| { type: "reverting" }
	| { type: "error"; error: unknown };

/**
 * Whether the server holds messages older than those loaded: a session loads
 * its newest page first and older pages after, following `message.list`'s
 * cursor (`loading` while a page is on its way).
 */
export type OpenCodeOlderHistory =
	| { type: "complete" }
	| { type: "available"; cursor: string }
	| { type: "loading"; cursor: string }
	| { type: "failed"; cursor: string; error: unknown };

/** One Kilo v2 session as a thread: its info, transcript, activity and pending prompts. */
export type OpenCodeThreadState = {
	sessionId: string;
	session: SessionInfo | null;
	/** Running per `session.active` and `session.execution.*`; v2 has no session status. */
	running: boolean;
	loadState: OpenCodeLoadState;
	/** Absent means complete. */
	olderHistory?: OpenCodeOlderHistory;
	runState: OpenCodeRunState;
	/** The messages the transcript shows, in transcript order, as `message.list` serves them. */
	messages: Transcript;
	/**
	 * Every loaded message, older ones the transcript doesn't show yet first
	 * (kilo.chat reads them in the background); `messages` when absent.
	 */
	allMessages?: Transcript;
	childSessionsById: Readonly<Record<string, OpenCodeThreadState>>;
	pendingUserMessages: Readonly<Record<string, PendingUserMessage>>;
	interactions: {
		permissions: {
			pending: Readonly<Record<string, PermissionRequest>>;
			resolved: Readonly<
				Record<
					string,
					{
						request: PermissionRequest;
						reply: OpenCodePermissionResponse;
						respondedAt: number;
					}
				>
			>;
		};
		/** The question tool's forms (`metadata.kind: "question"`). */
		questions: {
			pending: Readonly<Record<string, FormInfo>>;
			answered: Readonly<
				Record<
					string,
					{ request: FormInfo; answers: readonly QuestionAnswer[]; respondedAt: number }
				>
			>;
			rejected: Readonly<Record<string, { request: FormInfo; rejectedAt: number }>>;
		};
	};
	sync: {
		lastHistoryLoadAt?: number;
		lastEventAt?: number;
	};
};

export type OpenCodeUserMessageOptions = {
	model?: { providerID: string; modelID: string } | undefined;
	agent?: string | undefined;
};

export type OpenCodeSessionRef = {
	id: string;
	directory?: string | undefined;
};

export type OpenCodeSessionListPage = {
	sessions: readonly SessionInfo[];
	/** Opaque cursor for the next page; absent when the listing is exhausted. */
	nextCursor?: string | undefined;
};

/**
 * Where a runtime's threads come from: one controller per session, whose
 * state a host may share with other runtimes (kilo.chat's window-wide
 * ChatStore).
 */
export type OpenCodeThreadSource = {
	controllerFor(sessionId: string): OpenCodeThreadControllerLike;
	/**
	 * Holds a draft's first message until the backend's `initializeSession`
	 * has made its session, then sends it, whether or not this runtime is
	 * still mounted; settles once it was sent, or creating the session failed.
	 */
	holdFirstMessage(message: AppendMessage, options: OpenCodeUserMessageOptions): Promise<void>;
	/** The session's own title, when known. */
	sessionTitle?(sessionId: string): string | undefined;
};

export type OpenCodeRuntimeBackend = {
	/** One v2 client: session calls take only the session id, the server resolves its location. */
	client: OpenCodeClient;
	initializeSession(): Promise<OpenCodeSessionRef>;
	threads: OpenCodeThreadSource;
	/**
	 * Paged session listing for the thread list. When present, the adapter
	 * forwards `list({ after })` here and surfaces `nextCursor` so
	 * RemoteThreadList can `loadMore`.
	 */
	listSessionPage?(params: { after?: string }): Promise<OpenCodeSessionListPage>;
};

export type OpenCodeRuntimeOptions = ExternalStoreSharedOptions & {
	/**
	 * Called whenever the active thread's canonical (remote) ID changes. Only
	 * the settled remote ID is emitted: while a freshly created thread is still
	 * optimistic the value is `undefined`.
	 */
	onThreadIdChange?: ((threadId: string | undefined) => void) | undefined;
	backend: OpenCodeRuntimeBackend;
	initialSessionId?: string | undefined;
	defaultModel?: { providerID: string; modelID: string } | undefined;
	defaultAgent?: string | undefined;
	onError?: (error: unknown) => void;
	/**
	 * Enables a per-thread client-side composer queue. `create` supplies each
	 * thread's queue instead of the built-in one, e.g. one kept outside the
	 * runtime so it outlives it.
	 */
	messageQueue?:
		| (OpenCodeMessageQueueOptions & {
				create?: ((threadId: string) => OpenCodeMessageQueueController) | undefined;
		  })
		| undefined;
	adapters?:
		| {
				attachments?: AttachmentAdapter;
				speech?: SpeechSynthesisAdapter;
				dictation?: DictationAdapter;
				voice?: RealtimeVoiceAdapter;
				feedback?: FeedbackAdapter;
		  }
		| undefined;
};

export type OpenCodeRuntimeExtras = {
	session: SessionInfo | null;
	state: OpenCodeThreadState;
	permissions: OpenCodeThreadState["interactions"]["permissions"]["pending"];
	questions: OpenCodeThreadState["interactions"]["questions"]["pending"];
	fork: (messageId: string) => Promise<string>;
	revert: (messageId: string) => Promise<void>;
	unrevert: () => Promise<void>;
	cancel: () => Promise<void>;
	refresh: () => Promise<void>;
	/** Loads the next older page of the history. */
	loadOlder: () => Promise<void>;
	replyToPermission: (permissionId: string, response: OpenCodePermissionResponse) => Promise<void>;
	replyToQuestion: (questionId: string, answers: readonly QuestionAnswer[]) => Promise<void>;
	rejectQuestion: (questionId: string) => Promise<void>;
	/** Present when the runtime was created with `messageQueue`. */
	messageQueue?: OpenCodeMessageQueueControls | undefined;
};

export type OpenCodeRuntime = AssistantRuntime;

export type OpenCodeThreadStateSelector<T> = (state: OpenCodeThreadState) => T;

export type OpenCodeThreadControllerSnapshot = OpenCodeThreadState;

export type OpenCodeThreadControllerLike = {
	getState(): OpenCodeThreadControllerSnapshot;
	subscribe(listener: () => void): () => void;
	load(force?: boolean): Promise<void>;
	refresh(): Promise<void>;
	loadOlder(): Promise<void>;
	sendMessage(message: AppendMessage, options?: OpenCodeUserMessageOptions): Promise<void>;
	stageMessage(message: AppendMessage, options?: OpenCodeUserMessageOptions): Promise<void>;
	sendStagedMessage(parentId: string, options?: OpenCodeUserMessageOptions): Promise<boolean>;
	cancel(): Promise<void>;
	revert(messageId: string): Promise<void>;
	unrevert(): Promise<void>;
	fork(messageId: string): Promise<string>;
	replyToPermission(permissionId: string, response: OpenCodePermissionResponse): Promise<void>;
	replyToQuestion(questionId: string, answers: readonly QuestionAnswer[]): Promise<void>;
	rejectQuestion(questionId: string): Promise<void>;
};

export type OpenCodeProjectedThreadMessage = ThreadMessageLike;

/** Where a projected message came from: the v2 messages behind it (one per step for an assistant turn). */
export type OpenCodeMessageSource = {
	readonly messages: readonly SessionMessageInfo[];
	readonly pending?: boolean;
	readonly clientId?: string;
	readonly error?: string | undefined;
};

export type { AppendMessage, ThreadMessageLike, ThreadUserMessagePart } from "@assistant-ui/react";
