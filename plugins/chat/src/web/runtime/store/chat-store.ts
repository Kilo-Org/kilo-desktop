import type {
	FormInfo,
	OpenCodeClient,
	PermissionRequest,
	SessionInfo,
	SessionMessageAssistantTool,
	SessionMessageInfo,
	SessionMessagesResponse,
} from "@kilocode/client";

import { SERVER_CONNECTED, type KiloEventFrame, type KiloServerEvent } from "./events";
import {
	foldTranscriptEvent,
	indexMessages,
	isSafeToReplay,
	TranscriptDraft,
	type Transcript,
} from "./kilo-transcript";
import type {
	ChatSession,
	KiloPromptSender,
	OlderHistory,
	OutboxEntry,
	OutboxKind,
	PermissionReply,
	PromptMessagePart,
	PromptSendOptions,
	QuestionAnswer,
	RunState,
	SessionInteractions,
	SessionStatus,
} from "./types";

/*
 * The window's Kilo v2 sessions, held once however many panes show them:
 * every agent, plan and subagent pane reads the same state (modeled on Kilo's
 * own client, `packages/client/src/solid/data.ts`, reimplemented here without
 * Solid, as plain immutable state behind subscriptions).
 *
 * - State. Each session is one immutable `ChatSession`, replaced on every
 *   change; its `messages` carry an id → position index beside them. Events
 *   arrive in batches (`applyBatch`); a batch folds into each session it
 *   touches once and notifies that session's subscribers once, and tree
 *   subscribers of it and of every session above it.
 * - Snapshots. A session's snapshot (`session.get`, the newest page of
 *   `message.list`, `session.active`, its permissions and forms) is read in
 *   one go. Events arriving while it is read still apply to what is shown,
 *   and are kept; the snapshot is committed with them folded over it, those
 *   it may already reflect skipped (`isSafeToReplay`). Streamed text a read
 *   lacks comes from `LiveParts`, which patches the read when it is first
 *   looked at: deltas that arrived before that are in it, those after replay.
 *   A newer execution event wins over the `session.active` read this way.
 * - Paging. A session opens on its newest page (hiding any leading mid-turn
 *   messages before the first prompt until older pages arrive, reading one more
 *   page upfront only when the whole newest page belongs to a single turn, plus
 *   everything up to a staged revert's boundary). While
 *   a pane shows it, its older pages are then read in the background, hidden
 *   (`hiddenCount`): the conversation map covers the whole history, while the
 *   transcript renders only the newest page and what the reader scrolled back
 *   to (`loadMore` shows hidden messages at once, or reads a page when none
 *   is hidden). Rendering, not reading, is what made long chats slow.
 *   A reconnect reads the newest page again and closes the gap to what is
 *   loaded with up to three growing older pages, keeping every older page
 *   loaded and reading again the kept messages that were still running; a
 *   longer gap starts over from the newest page.
 * - Retention. A session is held while a pane shows it (`retain`) or
 *   something subscribes to it, and the three root sessions viewed last stay
 *   too, each with its tree of subagent sessions. Everything else is
 *   evicted, and its events are dropped from then on.
 * - Outbox. A prompt, `/command` or compaction shows at once, until the
 *   server admits it (see `OutboxEntry`); a prompt that fails to send stays,
 *   marked failed, a command or compaction is rolled back. A session's sends
 *   leave in the order they were made: each waits for the one before it to
 *   have left (a command, whose request stays open while it runs, for
 *   SEQUENCE_HANDOFF_MS after leaving).
 * - Drafts. A draft's first message is held here until its session exists
 *   (`createDraft`), and sent from here: the pane that wrote it may be gone
 *   by then.
 * - Subagents. The sessions a session's subagent calls run in are loaded as
 *   they appear, and every session's permissions and forms are read again
 *   after a reconnect, child sessions' included.
 */

export const INITIAL_PAGE_SIZE = 50;
/** How many older messages a scroll to the top shows (or reads, when none is loaded). */
export const OLDER_PAGE_SIZE = 50;
/** Pages read in the background are as large as `message.list` serves. */
export const BACKGROUND_PAGE_SIZE = 200;
/** How long after a session is shown its background reads start, leaving its first screen alone. */
export const BACKGROUND_DELAY_MS = 300;
/** Older pages a reconnect may read to reach the loaded history: a short gap costs one small page. */
export const BRIDGE_PAGE_LIMITS = [20, 40, 140] as const;
/** Root sessions kept after their panes close, besides those shown. */
export const RECENT_ROOT_LIMIT = 3;
/** Unretained prefetched root sessions kept warm for the hovered/pressed work session. */
export const PREFETCH_ROOT_LIMIT = 4;
/** Trailing window for a burst of events that each ask for the same read. */
export const SETTLE_MS = 150;
/** How long a send that stays open (a command) holds its session's next send after leaving. */
export const SEQUENCE_HANDOFF_MS = 250;
/** The largest page `message.list` serves. */
const MAX_PAGE_SIZE = 200;

/** A message id the server accepts (`msg_…`), increasing with time like kilo2's own. */
export const createMessageId = () =>
	`msg_${Date.now().toString(36).padStart(9, "0")}${Math.random().toString(36).slice(2, 12)}`;

export const isQuestionForm = (form: Pick<FormInfo, "metadata"> | undefined): boolean =>
	form?.metadata?.kind === "question";

/** A form reply's answer object (`{ q0: …, q1: … }`) from labels per question. */
export const toFormAnswer = (form: FormInfo, answers: readonly QuestionAnswer[]) => {
	const answer: Record<string, string | string[]> = {};
	for (const [index, field] of form.fields.entries()) {
		const chosen = answers[index];
		if (!chosen || chosen.length === 0) continue;
		answer[field.key] = field.type === "multiselect" ? [...chosen] : chosen.join(", ");
	}
	return answer;
};

/** A form reply's answer (`{ q0: …, q1: … }`) as labels per question. */
const answersOf = (form: FormInfo, answer: unknown): string[][] => {
	const values = (answer ?? {}) as Record<string, unknown>;
	return form.fields.map((field) => {
		const value = values[field.key];
		if (Array.isArray(value)) return value.map(String);
		return value === undefined || value === "" ? [] : [String(value)];
	});
};

/** The tool that runs a subagent in a child session (kilo2's `subagent`). */
export const SUBAGENT_TOOL = "subagent";

/** The child session a subagent call runs in (`state.metadata.sessionID`, set once it starts). */
export const childSessionIdOf = (
	tool: Pick<SessionMessageAssistantTool, "name" | "state">,
): string | undefined => {
	if (tool.name !== SUBAGENT_TOOL) return undefined;
	const metadata = (tool.state as { metadata?: unknown }).metadata;
	const value =
		typeof metadata === "object" && metadata !== null
			? (metadata as Record<string, unknown>).sessionID
			: undefined;
	return typeof value === "string" && value.length > 0 ? value : undefined;
};

const childIdsByMessage = new WeakMap<object, readonly string[]>();

/** The child sessions a message's subagent calls run in (cached: a streamed token replaces one message). */
const childSessionIdsOfMessage = (message: SessionMessageInfo): readonly string[] => {
	if (message.type !== "assistant") return [];
	let ids = childIdsByMessage.get(message);
	if (!ids) {
		ids = message.content.flatMap((item) => {
			const id = item.type === "tool" ? childSessionIdOf(item) : undefined;
			return id ? [id] : [];
		});
		childIdsByMessage.set(message, ids);
	}
	return ids;
};

const childSessionIdsOf = (sessionId: string, messages: Transcript): string[] => [
	...new Set(messages.flatMap(childSessionIdsOfMessage).filter((childId) => childId !== sessionId)),
];

const sameIds = (left: readonly string[], right: readonly string[]) =>
	left.length === right.length && left.every((id, index) => id === right[index]);

/** A message that later events still change: a reader that missed those events holds it as it was. */
const isUnsettled = (message: SessionMessageInfo): boolean =>
	message.type === "assistant"
		? !message.time.completed ||
			message.content.some(
				(part) =>
					part.type === "tool" &&
					(part.state.status === "streaming" || part.state.status === "running"),
			)
		: (message.type === "shell" || message.type === "compaction") && message.status === "running";

const hasStuckTool = (messages: Transcript): boolean =>
	messages.some(
		(message) =>
			message.type === "assistant" &&
			message.content.some(
				(part) =>
					part.type === "tool" &&
					(part.state.status === "streaming" || part.state.status === "running"),
			),
	);

/** Whether messages lie between the loaded history and a newer read (both oldest first). */
const isApart = (history: Transcript, fetched: Transcript): boolean => {
	const oldest = history[0];
	const first = fetched[0];
	if (!oldest || !first) return false;
	return (
		!history.some((message) => message.id === first.id) &&
		!fetched.some((message) => message.id === oldest.id)
	);
};

/** The loaded messages older than a newer read, or undefined when it doesn't start inside them. */
const keptBefore = (history: Transcript, fetched: Transcript): Transcript | undefined => {
	const at = history.findIndex((message) => message.id === fetched[0]?.id);
	return at < 0 ? undefined : history.slice(0, at);
};

const olderHistoryOf = (cursor: string | null | undefined): OlderHistory =>
	cursor ? { type: "available", cursor } : { type: "complete" };

/** The cursor to the page before `page`, read with `limit`: a short page is the oldest. */
const olderCursor = (page: SessionMessagesResponse, limit: number): string | undefined =>
	page.data.length >= limit ? (page.cursor.next ?? undefined) : undefined;

const cursorOf = (older: OlderHistory): string | undefined =>
	older.type === "complete" ? undefined : older.cursor;

/** `hidden` moved down to 0 or the nearest user message at or before it, so no turn is split. */
const turnStartAtOrBefore = (messages: Transcript, hidden: number): number => {
	for (let index = Math.min(hidden, messages.length); index > 0; index -= 1) {
		if (messages[index]?.type === "user") return index;
	}
	return 0;
};

/** Whether the hidden prefix holds at least one complete turn's prompt. */
const hasHiddenTurn = (session: ChatSession): boolean => {
	if (session.hiddenCount === 0) return false;
	for (let index = 0; index < session.hiddenCount; index += 1) {
		if (session.messages[index]?.type === "user") return true;
	}
	return false;
};

/**
 * `next` with its hidden count kept valid (within the messages, on a turn's
 * start, never past a staged revert's boundary) and its child sessions read
 * from what it shows.
 */
const settleShown = (previous: ChatSession, next: ChatSession): ChatSession => {
	let hidden = turnStartAtOrBefore(next.messages, next.hiddenCount);
	const boundary = next.info?.revert?.messageID;
	const boundaryAt = boundary === undefined ? undefined : next.messageIndex.get(boundary);
	if (boundaryAt !== undefined && boundaryAt <= hidden) {
		hidden = turnStartAtOrBefore(next.messages, Math.max(0, boundaryAt - OLDER_PAGE_SIZE));
	}
	const shownChanged = hidden !== previous.hiddenCount || next.messages !== previous.messages;
	const childSessionIds = shownChanged
		? childSessionIdsOf(next.sessionId, next.messages.slice(hidden))
		: next.childSessionIds;
	const children = sameIds(childSessionIds, previous.childSessionIds)
		? previous.childSessionIds
		: childSessionIds;
	if (hidden === next.hiddenCount && children === next.childSessionIds) return next;
	return { ...next, hiddenCount: hidden, childSessionIds: children };
};

const EMPTY_INTERACTIONS: SessionInteractions = {
	permissions: { pending: {}, resolved: {} },
	questions: { pending: {}, answered: {}, rejected: {} },
};

const INITIAL_STATUS: SessionStatus = {
	loadState: { type: "idle" },
	running: false,
	runState: { type: "idle" },
	olderHistory: { type: "complete" },
};

const EMPTY_INDEX: ReadonlyMap<string, number> = new Map();

export const createChatSession = (sessionId: string, parentSessionId?: string): ChatSession => ({
	sessionId,
	info: null,
	messages: [],
	messageIndex: EMPTY_INDEX,
	hiddenCount: 0,
	status: INITIAL_STATUS,
	interactions: EMPTY_INTERACTIONS,
	outbox: [],
	childSessionIds: [],
	parentSessionId,
});

const isBusy = (runState: RunState) =>
	runState.type === "cancelling" || runState.type === "reverting";

/** The run state once the session is (not) running. */
const runStateFor = (current: RunState, running: boolean, keepError = false): RunState => {
	if (running) return isBusy(current) ? current : { type: "streaming" };
	return keepError && current.type === "error" ? current : { type: "idle" };
};

/** Whether a session is running or about to (shown working). */
export const isChatSessionRunning = (session: ChatSession): boolean =>
	session.status.running ||
	session.status.runState.type === "streaming" ||
	isBusy(session.status.runState);

const SESSION_INFO_EVENTS: Record<
	string,
	(session: SessionInfo, event: KiloEventFrame) => SessionInfo
> = {
	"session.renamed": (session, event) => ({ ...session, title: String(event.data.title ?? "") }),
	"session.metadata.updated": (session, event) => ({
		...session,
		metadata: event.data.metadata as never,
	}),
	"session.permissions": (session, event) => ({
		...session,
		permissions: event.data.permissions as never,
	}),
	"session.agent.selected": (session, event) => ({ ...session, agent: String(event.data.agent) }),
	"session.model.selected": (session, event) => ({ ...session, model: event.data.model as never }),
	"session.moved": (session, event) => ({ ...session, location: event.data.location as never }),
	"session.archived": (session, event) => ({
		...session,
		time: { ...session.time, archived: event.created ?? Date.now() },
	}),
	"session.unarchived": (session) => {
		const { archived: _archived, ...time } = session.time;
		return { ...session, time };
	},
	"session.usage.updated": (session, event) => ({
		...session,
		cost: event.data.cost as number,
		tokens: event.data.tokens as never,
	}),
	"session.revert.staged": (session, event) => ({ ...session, revert: event.data.revert as never }),
	"session.revert.cleared": (session) => {
		const { revert: _revert, ...rest } = session;
		return rest;
	},
	"session.revert.committed": (session) => {
		const { revert: _revert, ...rest } = session;
		return rest;
	},
};

const EXECUTION_ENDED = new Set([
	"session.execution.succeeded",
	"session.execution.failed",
	"session.execution.interrupted",
]);

/**
 * One session's state being changed by a batch: every field starts as the
 * session's own, and the transcript folds into a draft.
 */
class SessionWork {
	readonly base: ChatSession;
	readonly draft: TranscriptDraft;
	info: SessionInfo | null;
	status: SessionStatus;
	interactions: SessionInteractions;
	outbox: readonly OutboxEntry[];

	constructor(base: ChatSession, messages?: Transcript) {
		this.base = base;
		this.draft = messages
			? new TranscriptDraft(messages)
			: new TranscriptDraft(base.messages, base.messageIndex);
		this.info = base.info;
		this.status = base.status;
		this.interactions = base.interactions;
		this.outbox = base.outbox;
	}

	setStatus(patch: Partial<SessionStatus>): void {
		const next = { ...this.status, ...patch };
		const changed = (Object.keys(patch) as (keyof SessionStatus)[]).some(
			(key) => next[key] !== this.status[key],
		);
		if (changed) this.status = next;
	}

	setRunning(running: boolean): void {
		this.setStatus({ running, runState: runStateFor(this.status.runState, running) });
	}

	/** The new session, or the base when nothing changed. */
	finish(extra: Partial<ChatSession> = {}): ChatSession {
		const { messages, index } = this.draft.result();
		const outbox = withoutAdmitted(this.outbox, index);
		const next = settleShown(this.base, {
			...this.base,
			info: this.info,
			messages,
			messageIndex: index,
			status: this.status,
			interactions: this.interactions,
			outbox,
			...extra,
		});
		const unchanged =
			Object.keys(extra).length === 0 &&
			(Object.keys(next) as (keyof ChatSession)[]).every((key) => next[key] === this.base[key]);
		return unchanged ? this.base : next;
	}
}

/** Drops the prompts the transcript now holds (a prompt is sent with its client id). */
const withoutAdmitted = (
	outbox: readonly OutboxEntry[],
	index: ReadonlyMap<string, number>,
): readonly OutboxEntry[] =>
	outbox.some((entry) => index.has(entry.clientId))
		? outbox.filter((entry) => !index.has(entry.clientId))
		: outbox;

function withPermissions(
	interactions: SessionInteractions,
	permissions: SessionInteractions["permissions"],
): SessionInteractions {
	return { ...interactions, permissions };
}

function withQuestions(
	interactions: SessionInteractions,
	questions: SessionInteractions["questions"],
): SessionInteractions {
	return { ...interactions, questions };
}

function resolvePermission(
	interactions: SessionInteractions,
	permissionId: string,
	reply: PermissionReply,
): SessionInteractions {
	const { [permissionId]: request, ...pending } = interactions.permissions.pending;
	if (!request) return interactions;
	return withPermissions(interactions, {
		pending,
		resolved: {
			...interactions.permissions.resolved,
			[permissionId]: { request, reply, respondedAt: Date.now() },
		},
	});
}

function settleQuestion(
	interactions: SessionInteractions,
	questionId: string,
	outcome: { readonly answers: readonly QuestionAnswer[] } | "rejected",
): SessionInteractions {
	const { [questionId]: request, ...pending } = interactions.questions.pending;
	if (!request) return interactions;
	const { questions } = interactions;
	return withQuestions(
		interactions,
		outcome === "rejected"
			? {
					...questions,
					pending,
					rejected: { ...questions.rejected, [questionId]: { request, rejectedAt: Date.now() } },
				}
			: {
					...questions,
					pending,
					answered: {
						...questions.answered,
						[questionId]: { request, answers: outcome.answers, respondedAt: Date.now() },
					},
				},
	);
}

const interactionsLoaded = (
	interactions: SessionInteractions,
	requests: readonly PermissionRequest[],
	forms: readonly FormInfo[],
): SessionInteractions => ({
	permissions: {
		...interactions.permissions,
		pending: Object.fromEntries(requests.map((request) => [request.id, request])),
	},
	questions: {
		...interactions.questions,
		pending: Object.fromEntries(forms.filter(isQuestionForm).map((form) => [form.id, form])),
	},
});

/** What a session's read of the server brought. */
interface Snapshot {
	readonly info: SessionInfo;
	readonly messages: Transcript;
	readonly hiddenCount?: number | undefined;
	readonly olderHistory: OlderHistory | undefined;
	readonly running: boolean | undefined;
	readonly permissions: readonly PermissionRequest[] | undefined;
	readonly forms: readonly FormInfo[] | undefined;
	/** How many events had arrived when the newest page's messages were looked at. */
	readonly overlayMark: number;
}

interface SessionEntry {
	state: ChatSession;
	readonly listeners: Set<() => void>;
	readonly treeListeners: Set<() => void>;
	retainCount: number;
	/** Events kept while a snapshot is read, to fold over it. */
	overlay: KiloServerEvent[] | undefined;
	sync: Promise<void> | undefined;
	syncAgain: boolean;
	syncTimer: ReturnType<typeof setTimeout> | undefined;
	/** The older page being read, shown or hidden. */
	readingOlder: Promise<void> | undefined;
	/** The background read of the session's older pages, while one runs. */
	background: Promise<void> | undefined;
	/** The session's last send, once it has left. */
	sendChain: Promise<unknown>;
	/** Commands that left and wait for their inbox item, oldest first. */
	commandsInFlight: string[];
	readonly staged: Map<string, { options: PromptSendOptions; parts: readonly PromptMessagePart[] }>;
	evicted: boolean;
}

interface HeldMessage {
	readonly parts: readonly PromptMessagePart[];
	readonly options: PromptSendOptions;
	readonly sender: KiloPromptSender;
	readonly resolve: () => void;
	readonly reject: (error: unknown) => void;
}

/**
 * A draft's first messages, held until its session exists, and sent from the
 * store: the pane that wrote them may be gone by then.
 */
export interface ChatDraft {
	/**
	 * Sends a message to the draft's session, held until the session exists.
	 * Settles once it was sent, or creating its session failed.
	 */
	hold(
		parts: readonly PromptMessagePart[],
		options: PromptSendOptions,
		sender: KiloPromptSender,
	): Promise<void>;
	/** The draft's session exists: what is held is sent to it. */
	created(sessionId: string, info?: SessionInfo): void;
	/** The draft's session couldn't be created: what is held is dropped. */
	failed(error: unknown): void;
}

export interface ChatStoreOptions {
	/** The window's client for the running server. */
	readonly client: OpenCodeClient;
	/** Failed reads nobody awaits. */
	readonly onError?: (error: unknown) => void;
	/** Read shown sessions' older pages in the background (default true). */
	readonly backgroundReads?: boolean;
}

type ReduceMode = "live" | "replay" | "after-read";

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export class ChatStore {
	readonly #client: OpenCodeClient;
	readonly #onError: (error: unknown) => void;
	readonly #backgroundReads: boolean;
	readonly #sessions = new Map<string, SessionEntry>();
	/** Root sessions by when they were last shown, latest first. */
	#recentRoots: string[] = [];
	/** Prefetched root sessions kept warm separately so hovering never evicts recent roots. */
	#prefetchedRoots: string[] = [];
	#hasConnected = false;
	readonly #dirty = new Set<string>();
	#disposed = false;

	constructor(options: ChatStoreOptions) {
		this.#client = options.client;
		this.#onError =
			options.onError ?? ((error) => console.error("[kilo.chat] Reading a chat failed", error));
		this.#backgroundReads = options.backgroundReads ?? true;
	}

	// --- Reading ---

	getSession(sessionId: string): ChatSession | undefined {
		return this.#sessions.get(sessionId)?.state;
	}

	/** The session ids held now. */
	sessionIds(): string[] {
		return [...this.#sessions.keys()];
	}

	/** Called once per change to the session (and kept across its eviction). */
	subscribe(sessionId: string, listener: () => void): () => void {
		const entry = this.#ensure(sessionId);
		entry.listeners.add(listener);
		return () => {
			entry.listeners.delete(listener);
			this.#evictUnretained();
		};
	}

	/** Called once per change to the session or any session below it. */
	subscribeTree(sessionId: string, listener: () => void): () => void {
		const entry = this.#ensure(sessionId);
		entry.treeListeners.add(listener);
		return () => {
			entry.treeListeners.delete(listener);
			this.#evictUnretained();
		};
	}

	/** The session's root: the session no subagent call runs. */
	rootOf(sessionId: string): string {
		const seen = new Set<string>();
		let current = sessionId;
		while (!seen.has(current)) {
			seen.add(current);
			const state = this.#sessions.get(current)?.state;
			const parent = state?.parentSessionId ?? state?.info?.parentID;
			if (!parent) return current;
			current = parent;
		}
		return current;
	}

	// --- Lifecycle ---

	/**
	 * Holds the session while a pane shows it, loading it if it isn't. The
	 * returned release lets it go (at most once).
	 */
	retain(sessionId: string): () => void {
		const entry = this.#ensure(sessionId);
		entry.retainCount += 1;
		const root = this.rootOf(sessionId);
		this.#recentRoots = [root, ...this.#recentRoots.filter((id) => id !== root)];
		const { loadState } = entry.state.status;
		if (loadState.type === "idle" || loadState.type === "error") {
			void this.load(sessionId).catch(() => undefined);
		} else {
			this.#readInBackground(entry);
		}
		let released = false;
		return () => {
			if (released) return;
			released = true;
			entry.retainCount -= 1;
			this.#evictUnretained();
		};
	}

	/** Reads the session's snapshot (again, with `force`, or when not loaded). */
	load(sessionId: string, { force = false }: { readonly force?: boolean } = {}): Promise<void> {
		const entry = this.#ensure(sessionId);
		if (!force) {
			if (entry.sync) return entry.sync;
			if (entry.state.status.loadState.type === "ready") return Promise.resolve();
		}
		return this.#sync(entry);
	}

	/**
	 * Reads `sessionId`'s snapshot ahead of opening so mounting a pane for it
	 * renders from memory on the first commit. Kept outside `#recentRoots` so
	 * hovering the session list never evicts recently opened sessions.
	 */
	prefetch(sessionId: string): Promise<void> {
		const entry = this.#ensure(sessionId);
		const root = this.rootOf(sessionId);
		this.#prefetchedRoots = [root, ...this.#prefetchedRoots.filter((id) => id !== root)];
		this.#evictUnretained();
		if (entry.sync) return entry.sync;
		if (entry.state.status.loadState.type === "ready") return Promise.resolve();
		return this.#sync(entry).catch(() => {
			// Best effort: an unretained prefetch failure resets to idle so opening retries cleanly.
			if (!entry.evicted && !this.#isHeld(entry) && entry.state.status.loadState.type === "error") {
				this.#setStatus(entry, { loadState: { type: "idle" } });
			}
		});
	}

	/**
	 * A session this window just created: it has no history yet, so it is
	 * ready at once, and a `message.list` racing its first prompt can't
	 * replace what that prompt brings.
	 */
	registerCreated(sessionId: string, info?: SessionInfo): void {
		const entry = this.#ensure(sessionId);
		this.#recentRoots = [sessionId, ...this.#recentRoots.filter((id) => id !== sessionId)];
		if (entry.state.status.loadState.type === "ready") return;
		this.#commit(entry, {
			...entry.state,
			info: info ?? entry.state.info,
			status: { ...entry.state.status, loadState: { type: "ready" } },
			lastHistoryLoadAt: Date.now(),
		});
		this.#notify();
		if (!info) {
			void this.#client.session
				.get({ sessionID: sessionId })
				.then((loaded) => {
					if (entry.evicted || entry.state.info) return;
					this.#commit(entry, { ...entry.state, info: loaded });
					this.#notify();
				})
				.catch(this.#onError);
		}
	}

	/**
	 * Shows the next older page: hidden messages at once, else read from the
	 * server (waiting for a background page on its way, which it then shows).
	 */
	async loadMore(sessionId: string): Promise<void> {
		const entry = this.#sessions.get(sessionId);
		if (!entry) return;
		const canReveal = () =>
			hasHiddenTurn(entry.state) ||
			(entry.state.hiddenCount > 0 && entry.state.status.olderHistory.type === "complete");
		if (!canReveal() && entry.readingOlder) await entry.readingOlder;
		if (entry.evicted) return;
		if (canReveal()) {
			this.#reveal(entry, { count: OLDER_PAGE_SIZE });
			return;
		}
		await this.#readOlder(entry, { hide: false });
	}

	/** Shows every loaded message up to and including `messageId`'s turn (a map click). */
	reveal(sessionId: string, messageId: string): void {
		const entry = this.#sessions.get(sessionId);
		if (entry) this.#reveal(entry, { messageId });
	}

	/** Shows every loaded message (find in page searches what is shown). */
	revealAll(sessionId: string): void {
		const entry = this.#sessions.get(sessionId);
		if (entry) this.#reveal(entry, "all");
	}

	dispose(): void {
		this.#disposed = true;
		for (const entry of this.#sessions.values()) {
			entry.evicted = true;
			clearTimeout(entry.syncTimer);
		}
		this.#sessions.clear();
		this.#recentRoots = [];
		this.#prefetchedRoots = [];
		this.#hasConnected = false;
	}

	// --- Events ---

	/** One batch of the window's events: each session it touches is committed and notified once. */
	applyBatch(events: readonly KiloServerEvent[]): void {
		if (this.#disposed) return;
		const work = new Map<SessionEntry, SessionWork>();
		const settled = new Set<SessionEntry>();
		let reconnected = false;
		for (const event of events) {
			if (event.type === SERVER_CONNECTED) {
				reconnected = true;
				continue;
			}
			const entry = event.sessionId ? this.#sessions.get(event.sessionId) : undefined;
			if (!entry) continue;
			entry.overlay?.push(event);
			let sessionWork = work.get(entry);
			if (!sessionWork) {
				sessionWork = new SessionWork(entry.state);
				work.set(entry, sessionWork);
			}
			this.#reduce(entry, sessionWork, event, "live");
			if (EXECUTION_ENDED.has(event.type) || event.type === "session.idle") settled.add(entry);
			// The server rewrote the history the summary replaces.
			if (event.type === "session.compaction.ended") this.#scheduleSync(entry);
		}
		for (const [entry, sessionWork] of work) this.#commit(entry, sessionWork.finish());
		this.#notify();
		for (const entry of settled) {
			// A tool left streaming or running after its run ended missed its end.
			if (!entry.state.status.running && hasStuckTool(entry.state.messages)) {
				this.#scheduleSync(entry);
			}
		}
		if (reconnected) this.#resyncAll();
	}

	// --- Prompts ---

	/** Sends a prompt; shown at once, until the server admits it. */
	send(
		sessionId: string,
		parts: readonly PromptMessagePart[],
		options: PromptSendOptions,
		sender: KiloPromptSender,
	): Promise<void> {
		const entry = this.#ensure(sessionId);
		const outbox = this.#addOutbox(entry, "prompt", parts);
		return this.#sendPrompt(entry, outbox.clientId, parts, options, sender);
	}

	/** Shows a prompt without sending it, for `sendStaged` to send later; its client id back. */
	stage(
		sessionId: string,
		parts: readonly PromptMessagePart[],
		options: PromptSendOptions,
	): string {
		const entry = this.#ensure(sessionId);
		const { clientId } = this.#addOutbox(entry, "prompt", parts);
		entry.staged.set(clientId, { options, parts });
		return clientId;
	}

	/** Sends a staged prompt; false when there is none by that id. */
	async sendStaged(
		sessionId: string,
		clientId: string,
		sender: KiloPromptSender,
		options?: PromptSendOptions,
	): Promise<boolean> {
		const entry = this.#sessions.get(sessionId);
		const staged = entry?.staged.get(clientId);
		if (!entry || !staged) return false;
		const current = entry.state.outbox.find((item) => item.clientId === clientId);
		if (current?.status === "failed" || !current) {
			this.#update(entry, (session) => ({
				...session,
				outbox: [
					...session.outbox.filter((item) => item.clientId !== clientId),
					{
						...(current ?? this.#outboxEntry(entry, "prompt", staged.parts, clientId)),
						status: "pending",
						error: undefined,
					},
				],
			}));
		}
		await this.#sendPrompt(entry, clientId, staged.parts, options ?? staged.options, sender);
		entry.staged.delete(clientId);
		return true;
	}

	/** Asks the server to compact the session; shown until its inbox takes it. */
	compact(sessionId: string): Promise<void> {
		const entry = this.#ensure(sessionId);
		const { clientId } = this.#addOutbox(entry, "compaction", []);
		const request = this.#chain(entry, () =>
			this.#client.session.compact({ sessionID: sessionId, id: clientId }),
		);
		return request.then(
			() => this.#removeOutbox(entry, clientId),
			(error: unknown) => {
				this.#removeOutbox(entry, clientId);
				throw error;
			},
		);
	}

	/** A draft's first messages, held until its session exists and then sent from here, in order. */
	createDraft(): ChatDraft {
		let sessionId: string | undefined;
		let held: HeldMessage[] = [];
		return {
			hold: (parts, options, sender) => {
				if (sessionId) return this.send(sessionId, parts, options, sender);
				return new Promise<void>((resolve, reject) => {
					held.push({ parts, options, sender, resolve, reject });
				});
			},
			created: (id, info) => {
				sessionId = id;
				this.registerCreated(id, info);
				const messages = held;
				held = [];
				for (const message of messages) {
					this.send(id, message.parts, message.options, message.sender).then(
						message.resolve,
						message.reject,
					);
				}
			},
			failed: (error) => {
				const messages = held;
				held = [];
				for (const message of messages) message.reject(error);
			},
		};
	}

	// --- Session actions ---

	async cancel(sessionId: string): Promise<void> {
		const entry = this.#ensure(sessionId);
		this.#setStatus(entry, { runState: { type: "cancelling" } });
		try {
			const { interrupted } = await this.#client.session.interrupt({ sessionID: sessionId });
			if (!interrupted) this.#setRunning(entry, false);
		} catch (error) {
			this.#setStatus(entry, { runState: { type: "error", error } });
			throw error;
		}
	}

	/** Stages a revert to before `messageId`; the next prompt commits it, `unrevert` clears it. */
	async revert(sessionId: string, messageId: string): Promise<void> {
		const entry = this.#ensure(sessionId);
		this.#setStatus(entry, { runState: { type: "reverting" } });
		try {
			const revert = await this.#client.session.revert.stage({
				sessionID: sessionId,
				messageID: messageId,
			});
			this.#update(entry, (session) => ({
				...session,
				info: session.info ? { ...session.info, revert } : session.info,
				status: { ...session.status, running: false, runState: { type: "idle" } },
			}));
		} catch (error) {
			this.#setStatus(entry, { runState: { type: "error", error } });
			throw error;
		}
	}

	async unrevert(sessionId: string): Promise<void> {
		const entry = this.#ensure(sessionId);
		this.#setStatus(entry, { runState: { type: "reverting" } });
		try {
			await this.#client.session.revert.clear({ sessionID: sessionId });
			this.#update(entry, (session) => {
				if (!session.info)
					return {
						...session,
						status: { ...session.status, running: false, runState: { type: "idle" } },
					};
				const { revert: _revert, ...info } = session.info;
				return {
					...session,
					info,
					status: { ...session.status, running: false, runState: { type: "idle" } },
				};
			});
		} catch (error) {
			this.#setStatus(entry, { runState: { type: "error", error } });
			throw error;
		}
	}

	/** Forks the session before `messageId`; the fork's id back. */
	async fork(sessionId: string, messageId: string): Promise<string> {
		const fork = await this.#client.session.fork({ sessionID: sessionId, before: messageId });
		return fork.id;
	}

	async replyToPermission(
		sessionId: string,
		permissionId: string,
		reply: PermissionReply,
	): Promise<void> {
		await this.#client.permission.reply({
			sessionID: sessionId,
			requestID: permissionId,
			decision: reply,
		});
		const entry = this.#sessions.get(sessionId);
		if (entry) {
			this.#update(entry, (session) => ({
				...session,
				interactions: resolvePermission(session.interactions, permissionId, reply),
			}));
		}
	}

	async replyToQuestion(
		sessionId: string,
		questionId: string,
		answers: readonly QuestionAnswer[],
	): Promise<void> {
		const form =
			this.#sessions.get(sessionId)?.state.interactions.questions.pending[questionId] ??
			(await this.#client.session.form.get({ sessionID: sessionId, formID: questionId }));
		await this.#client.session.form.reply({
			sessionID: sessionId,
			formID: questionId,
			answer: toFormAnswer(form, answers),
		});
		const entry = this.#sessions.get(sessionId);
		if (entry) {
			this.#update(entry, (session) => ({
				...session,
				interactions: settleQuestion(session.interactions, questionId, { answers }),
			}));
		}
	}

	async rejectQuestion(sessionId: string, questionId: string): Promise<void> {
		await this.#client.session.form.cancel({ sessionID: sessionId, formID: questionId });
		const entry = this.#sessions.get(sessionId);
		if (entry) {
			this.#update(entry, (session) => ({
				...session,
				interactions: settleQuestion(session.interactions, questionId, "rejected"),
			}));
		}
	}

	// --- Internals: state ---

	#ensure(sessionId: string): SessionEntry {
		let entry = this.#sessions.get(sessionId);
		if (!entry) {
			entry = {
				state: createChatSession(sessionId),
				listeners: new Set(),
				treeListeners: new Set(),
				retainCount: 0,
				overlay: undefined,
				sync: undefined,
				syncAgain: false,
				syncTimer: undefined,
				readingOlder: undefined,
				background: undefined,
				sendChain: Promise.resolve(),
				commandsInFlight: [],
				staged: new Map(),
				evicted: false,
			};
			this.#sessions.set(sessionId, entry);
		}
		return entry;
	}

	#commit(entry: SessionEntry, next: ChatSession): void {
		if (entry.evicted || next === entry.state) return;
		const previous = entry.state;
		entry.state = next;
		this.#dirty.add(next.sessionId);
		if (next.childSessionIds !== previous.childSessionIds) this.#adoptChildren(entry);
	}

	#update(entry: SessionEntry, change: (session: ChatSession) => ChatSession): void {
		this.#commit(entry, change(entry.state));
		this.#notify();
	}

	#setStatus(entry: SessionEntry, patch: Partial<SessionStatus>): void {
		const work = new SessionWork(entry.state);
		work.setStatus(patch);
		this.#commit(entry, work.finish());
		this.#notify();
	}

	#setRunning(entry: SessionEntry, running: boolean): void {
		const work = new SessionWork(entry.state);
		work.setRunning(running);
		this.#commit(entry, work.finish());
		this.#notify();
	}

	/** Notifies each changed session's subscribers, and tree subscribers above it, once. */
	#notify(): void {
		if (this.#dirty.size === 0) return;
		const changed = [...this.#dirty];
		this.#dirty.clear();
		const tree = new Set<SessionEntry>();
		const direct: SessionEntry[] = [];
		for (const sessionId of changed) {
			const entry = this.#sessions.get(sessionId);
			if (!entry) continue;
			direct.push(entry);
			const seen = new Set<string>();
			let current: string | undefined = sessionId;
			while (current && !seen.has(current)) {
				seen.add(current);
				const above = this.#sessions.get(current);
				if (above) tree.add(above);
				current = above?.state.parentSessionId ?? above?.state.info?.parentID;
			}
		}
		const listeners = new Set<() => void>();
		for (const entry of direct) for (const listener of entry.listeners) listeners.add(listener);
		for (const entry of tree) for (const listener of entry.treeListeners) listeners.add(listener);
		for (const listener of listeners) {
			try {
				listener();
			} catch (error) {
				console.error("[kilo.chat] A chat store listener threw", error);
			}
		}
	}

	/** Loads the child sessions a session's subagent calls run in, as they appear. */
	#adoptChildren(entry: SessionEntry): void {
		for (const childId of entry.state.childSessionIds) {
			let child = this.#sessions.get(childId);
			if (!child) {
				child = this.#ensure(childId);
				child.state = createChatSession(childId, entry.state.sessionId);
			} else if (!child.state.parentSessionId) {
				child.state = { ...child.state, parentSessionId: entry.state.sessionId };
			}
			const adopted = child;
			// Loaded after the commit that found it, so a batch still notifies once.
			queueMicrotask(() => {
				if (!adopted.evicted && adopted.state.status.loadState.type === "idle") {
					void this.load(childId).catch(() => undefined);
				}
			});
		}
	}

	#isHeld(entry: SessionEntry): boolean {
		return entry.retainCount > 0 || entry.listeners.size > 0 || entry.treeListeners.size > 0;
	}

	/** Evicts every session outside the trees shown now, the recent roots, and active prefetches. */
	#evictUnretained(): void {
		const heldRoots = new Set<string>();
		for (const [sessionId, entry] of this.#sessions) {
			if (this.#isHeld(entry)) heldRoots.add(this.rootOf(sessionId));
		}
		const recent = this.#recentRoots.filter((id) => !heldRoots.has(id)).slice(0, RECENT_ROOT_LIMIT);
		const recentSet = new Set(recent);
		const prefetched = this.#prefetchedRoots
			.filter((id) => !heldRoots.has(id) && !recentSet.has(id))
			.slice(0, PREFETCH_ROOT_LIMIT);
		const kept = new Set([...heldRoots, ...recent, ...prefetched]);
		this.#recentRoots = this.#recentRoots.filter((id) => kept.has(id));
		this.#prefetchedRoots = this.#prefetchedRoots.filter((id) => kept.has(id));
		const roots = new Map([...this.#sessions.keys()].map((id) => [id, this.rootOf(id)]));
		for (const [sessionId, root] of roots) {
			if (kept.has(root)) continue;
			const entry = this.#sessions.get(sessionId)!;
			entry.evicted = true;
			clearTimeout(entry.syncTimer);
			this.#sessions.delete(sessionId);
		}
	}

	// --- Internals: events ---

	/**
	 * One event folded into `work`. Replaying a snapshot's overlay, an event
	 * the snapshot may already hold is skipped, and nothing is admitted twice;
	 * a streamed delta that arrived after the snapshot's text was read folds.
	 */
	#reduce(entry: SessionEntry, work: SessionWork, event: KiloEventFrame, mode: ReduceMode): void {
		const data = event.data;
		switch (event.type) {
			case "session.execution.started":
				work.setRunning(true);
				return;
			case "permission.asked": {
				const request = data as unknown as PermissionRequest;
				if (work.interactions.permissions.pending[request.id]) return;
				work.interactions = withPermissions(work.interactions, {
					...work.interactions.permissions,
					pending: { ...work.interactions.permissions.pending, [request.id]: request },
				});
				return;
			}
			case "permission.replied":
				work.interactions = resolvePermission(
					work.interactions,
					String(data.requestID),
					data.reply as PermissionReply,
				);
				return;
			case "form.created": {
				const form = data.form as FormInfo;
				if (!isQuestionForm(form) || work.interactions.questions.pending[form.id]) return;
				work.interactions = withQuestions(work.interactions, {
					...work.interactions.questions,
					pending: { ...work.interactions.questions.pending, [form.id]: form },
				});
				return;
			}
			case "form.replied": {
				const form = work.interactions.questions.pending[String(data.id)];
				if (form) {
					work.interactions = settleQuestion(work.interactions, form.id, {
						answers: answersOf(form, data.answer),
					});
				}
				return;
			}
			case "form.cancelled":
				work.interactions = settleQuestion(work.interactions, String(data.id), "rejected");
				return;
			case "session.inbox.enqueued":
				if (mode === "live") this.#admit(entry, work, data);
				break;
			default:
				break;
		}
		const info = SESSION_INFO_EVENTS[event.type];
		if (info && work.info) work.info = info(work.info, event);
		const fold =
			mode === "live" ||
			(mode === "after-read" && isDelta(event)) ||
			isSafeToReplay(work.draft, event);
		if (fold) foldTranscriptEvent(work.draft, event);
		if (EXECUTION_ENDED.has(event.type)) work.setRunning(false);
	}

	/** An inbox item: the command or compaction in flight it admits leaves the outbox. */
	#admit(entry: SessionEntry, work: SessionWork, data: Readonly<Record<string, unknown>>): void {
		const inboxId = String(data.inboxID);
		const item = data.item as { type?: string } | undefined;
		if (work.outbox.some((outbox) => outbox.clientId === inboxId)) {
			if (item?.type === "compaction") {
				work.outbox = work.outbox.filter((outbox) => outbox.clientId !== inboxId);
			}
			return;
		}
		if (item?.type === "user") {
			const commandId = entry.commandsInFlight.shift();
			if (commandId) work.outbox = work.outbox.filter((outbox) => outbox.clientId !== commandId);
		} else if (item?.type === "compaction") {
			work.outbox = work.outbox.filter((outbox) => outbox.kind !== "compaction");
		}
	}

	#resyncAll(): void {
		const isReconnect = this.#hasConnected;
		this.#hasConnected = true;
		if (isReconnect && this.#prefetchedRoots.length > 0) {
			// Drop idle prefetches that may have missed events while disconnected; keep in-flight ones.
			this.#prefetchedRoots = this.#prefetchedRoots.filter(
				(id) => this.#sessions.get(id)?.sync !== undefined,
			);
			this.#evictUnretained();
		}
		for (const entry of this.#sessions.values()) {
			if (entry.state.status.loadState.type === "idle") continue;
			void this.#sync(entry).catch(() => undefined);
		}
	}

	#scheduleSync(entry: SessionEntry): void {
		clearTimeout(entry.syncTimer);
		entry.syncTimer = setTimeout(() => {
			entry.syncTimer = undefined;
			if (!entry.evicted) void this.#sync(entry).catch(() => undefined);
		}, SETTLE_MS);
	}

	// --- Internals: reads ---

	/** Reads the session's snapshot; a read asked for while one is on its way runs after it. */
	#sync(entry: SessionEntry): Promise<void> {
		if (entry.sync) {
			entry.syncAgain = true;
			return entry.sync;
		}
		const run = async (): Promise<void> => {
			do {
				entry.syncAgain = false;
				// Each read starts from what the one before it committed.
				// react-doctor-disable-next-line react-doctor/async-await-in-loop
				await this.#syncOnce(entry);
			} while (entry.syncAgain && !entry.evicted);
		};
		entry.sync = run().finally(() => {
			entry.sync = undefined;
		});
		return entry.sync;
	}

	async #syncOnce(entry: SessionEntry): Promise<void> {
		const initial = entry.state.status.loadState.type !== "ready";
		if (initial) this.#setStatus(entry, { loadState: { type: "loading" } });
		entry.overlay = [];
		try {
			// The guard checks eviction, which can only happen during the read.
			// react-doctor-disable-next-line react-doctor/async-defer-await
			const snapshot = await this.#readSnapshot(entry);
			if (entry.evicted) return;
			const overlay = entry.overlay ?? [];
			entry.overlay = undefined;
			this.#commitSnapshot(entry, snapshot, overlay);
			this.#notify();
			const boundary = snapshot.info.revert?.messageID;
			if (boundary && entry.state.messageIndex.get(boundary) === undefined) {
				await this.#loadUntil(entry, boundary);
			}
			this.#readInBackground(entry);
		} catch (error) {
			entry.overlay = undefined;
			if (entry.evicted) return;
			if (initial) this.#setStatus(entry, { loadState: { type: "error", error } });
			else this.#setStatus(entry, { runState: { type: "error", error } });
			this.#onError(error);
			throw error;
		}
	}

	/** Everything a session's snapshot holds, read together. */
	async #readSnapshot(entry: SessionEntry): Promise<Snapshot> {
		const sessionId = entry.state.sessionId;
		const client = this.#client;
		const loaded = entry.state.status.loadState.type === "ready";
		// The loaded messages, as the server has them: what the outbox shows isn't history.
		const history = loaded ? entry.state.messages : [];
		const [info, newest, active, permissions, forms] = await Promise.all([
			client.session.get({ sessionID: sessionId }),
			client.message.list({ sessionID: sessionId, limit: INITIAL_PAGE_SIZE }),
			client.session.active().catch(() => undefined),
			client.permission.list({ sessionID: sessionId }).catch(() => undefined),
			client.session.form.list({ sessionID: sessionId }).catch(() => undefined),
		]);
		const pages: SessionMessagesResponse[] = [newest];
		const limits: number[] = [INITIAL_PAGE_SIZE];
		// `pages` holds newest first; each page's data is newest first too.
		const ascending = () => {
			const all: SessionMessageInfo[] = [];
			for (let at = pages.length - 1; at >= 0; at -= 1) all.push(...[...pages[at]!.data].reverse());
			return all;
		};
		const nextCursor = () => olderCursor(pages.at(-1)!, limits.at(-1)!);
		// The newest page's streamed text is filled in (`LiveParts`) when its data is first read.
		const overlayMark = entry.overlay?.length ?? 0;
		let fetched = ascending();
		let initialHiddenCount = 0;
		if (history.length > 0) {
			for (const limit of BRIDGE_PAGE_LIMITS) {
				const cursor = nextCursor();
				if (!cursor || !isApart(history, fetched)) break;
				// Each bridge page needs the previous page's cursor.
				// react-doctor-disable-next-line react-doctor/async-await-in-loop
				pages.push(await client.message.list({ sessionID: sessionId, cursor, limit }));
				limits.push(limit);
				fetched = ascending();
			}
		} else if ((fetched[0]?.type === "assistant" || fetched[0]?.type === "idle") && nextCursor()) {
			const firstUser = fetched.findIndex((message) => message.type === "user");
			if (firstUser > 0) {
				// Hide the split turn's trailing messages rather than blocking first paint on a second RTT.
				initialHiddenCount = firstUser;
			} else {
				// The entire newest page belongs to one long turn: read one page older for its prompt.
				pages.push(
					await client.message.list({
						sessionID: sessionId,
						cursor: nextCursor()!,
						limit: OLDER_PAGE_SIZE,
					}),
				);
				limits.push(OLDER_PAGE_SIZE);
				fetched = ascending();
			}
		}
		const kept = keptBefore(history, fetched);
		let messages: Transcript = fetched;
		let olderHistory: OlderHistory | undefined = olderHistoryOf(nextCursor());
		if (kept) {
			// A kept message that was still running may have changed while its events were missed.
			const refreshed = new Map(
				(
					await Promise.all(
						kept
							.filter(isUnsettled)
							.map((message) =>
								client.session.message
									.get({ sessionID: sessionId, messageID: message.id })
									.catch(() => undefined),
							),
					)
				).flatMap((message) => (message ? [[message.id, message] as const] : [])),
			);
			// The older pages the reader loaded stay: a revert removes from its boundary on.
			messages = [...kept.map((message) => refreshed.get(message.id) ?? message), ...fetched];
			olderHistory = undefined;
		}
		return {
			info,
			messages,
			hiddenCount: initialHiddenCount,
			olderHistory,
			running: active ? sessionId in active : undefined,
			permissions,
			forms,
			overlayMark,
		};
	}

	/** The snapshot as the session's state, with the events kept while it was read folded over it. */
	#commitSnapshot(
		entry: SessionEntry,
		snapshot: Snapshot,
		overlay: readonly KiloServerEvent[],
	): void {
		const current = entry.state;
		const running = snapshot.running ?? current.status.running;
		const interactions =
			snapshot.permissions && snapshot.forms
				? interactionsLoaded(current.interactions, snapshot.permissions, snapshot.forms)
				: current.interactions;
		const base: ChatSession = {
			...current,
			info: snapshot.info,
			messages: snapshot.messages,
			messageIndex: indexMessages(snapshot.messages),
			// Messages kept from before the read stay hidden; a fresh read starts at its snapshot boundary.
			hiddenCount: snapshot.olderHistory ? (snapshot.hiddenCount ?? 0) : current.hiddenCount,
			interactions,
			status: {
				loadState: { type: "ready" },
				running,
				runState: runStateFor(current.status.runState, running, true),
				olderHistory:
					snapshot.olderHistory ??
					(cursorOf(current.status.olderHistory)
						? current.status.olderHistory
						: { type: "complete" }),
			},
			lastHistoryLoadAt: Date.now(),
		};
		const work = new SessionWork(base);
		for (const [position, event] of overlay.entries()) {
			this.#reduce(entry, work, event, position >= snapshot.overlayMark ? "after-read" : "replay");
		}
		this.#commit(entry, settleShown(current, work.finish()));
	}

	/**
	 * Reads a shown session's older pages in the background, hidden, until
	 * the history is complete or no pane shows the session: the conversation
	 * map covers them, and scrolling up shows them without a round trip.
	 * Starts BACKGROUND_DELAY_MS after it is asked for, leaving the session's
	 * first screen to load alone, and reads one page at a time behind the
	 * client's read cap, so it never competes with what the reader waits for.
	 */
	#readInBackground(entry: SessionEntry): void {
		if (!this.#backgroundReads || entry.background) return;
		const wanted = () =>
			!entry.evicted &&
			entry.retainCount > 0 &&
			entry.state.status.loadState.type === "ready" &&
			entry.state.status.olderHistory.type === "available";
		if (!wanted()) return;
		const run = async () => {
			await delay(BACKGROUND_DELAY_MS);
			while (wanted()) {
				// Each page continues from the previous page's cursor.
				// react-doctor-disable-next-line react-doctor/async-await-in-loop
				await this.#readOlder(entry, { hide: true });
			}
		};
		entry.background = run()
			.catch(() => undefined)
			.finally(() => {
				entry.background = undefined;
			});
	}

	/**
	 * Reads the next older page: shown (the reader reached the top with
	 * nothing hidden) or hidden (the background read). One at a time: both
	 * continue from the same cursor.
	 */
	#readOlder(entry: SessionEntry, { hide }: { readonly hide: boolean }): Promise<void> {
		entry.readingOlder ??= this.#readOlderPage(entry, hide).finally(() => {
			entry.readingOlder = undefined;
		});
		return entry.readingOlder;
	}

	async #readOlderPage(entry: SessionEntry, hide: boolean): Promise<void> {
		const older = entry.state.status.olderHistory;
		if (older.type === "complete" || older.type === "loading") return;
		const sessionId = entry.state.sessionId;
		const limit = hide ? BACKGROUND_PAGE_SIZE : OLDER_PAGE_SIZE;
		this.#setStatus(entry, { olderHistory: { type: "loading", cursor: older.cursor } });
		try {
			// The guards check eviction and a newer read, which can only happen during the read.
			// react-doctor-disable-next-line react-doctor/async-defer-await
			const page = await this.#client.message.list({
				sessionID: sessionId,
				cursor: older.cursor,
				limit,
			});
			if (entry.evicted) return;
			// A newer read replaced the history this page continues.
			if (cursorOf(entry.state.status.olderHistory) !== older.cursor) return;
			this.#prepend(entry, [...page.data].reverse(), olderHistoryOf(olderCursor(page, limit)), {
				hide,
			});
		} catch (error) {
			if (entry.evicted || cursorOf(entry.state.status.olderHistory) !== older.cursor) return;
			this.#setStatus(entry, {
				olderHistory: { type: "failed", cursor: older.cursor, error },
			});
			throw error;
		}
	}

	/** Every older page up to `messageId` (a staged revert's boundary), in one commit. */
	async #loadUntil(entry: SessionEntry, messageId: string): Promise<void> {
		const sessionId = entry.state.sessionId;
		const start = cursorOf(entry.state.status.olderHistory);
		let cursor = start;
		const pages: SessionMessageInfo[][] = [];
		while (cursor) {
			// Each page needs the previous page's cursor.
			// react-doctor-disable-next-line react-doctor/async-await-in-loop
			const page = await this.#client.message.list({
				sessionID: sessionId,
				cursor,
				limit: MAX_PAGE_SIZE,
			});
			pages.unshift([...page.data].reverse());
			cursor = olderCursor(page, MAX_PAGE_SIZE);
			if (page.data.some((message) => message.id === messageId)) break;
		}
		if (entry.evicted || cursorOf(entry.state.status.olderHistory) !== start) return;
		this.#prepend(entry, pages.flat(), olderHistoryOf(cursor), { hide: false });
	}

	/** Adds `older` before the loaded messages: hidden (read in the background) or shown. */
	#prepend(
		entry: SessionEntry,
		older: Transcript,
		olderHistory: OlderHistory,
		{ hide }: { readonly hide: boolean },
	): void {
		this.#update(entry, (session) => {
			const held = session.messageIndex;
			const added = older.filter((message) => !held.has(message.id));
			const messages = [...added, ...session.messages];
			return settleShown(session, {
				...session,
				messages,
				messageIndex: indexMessages(messages),
				hiddenCount: hide ? session.hiddenCount + added.length : 0,
				status: { ...session.status, olderHistory },
			});
		});
	}

	/** Shows hidden messages: up to `count` more, or all of them, or up to and including `messageId`'s turn. */
	#reveal(entry: SessionEntry, target: { count: number } | { messageId: string } | "all"): void {
		this.#update(entry, (session) => {
			let hidden = 0;
			if (target !== "all" && "count" in target) {
				hidden = Math.max(0, session.hiddenCount - target.count);
			} else if (target !== "all") {
				const at = session.messageIndex.get(target.messageId);
				if (at === undefined || at >= session.hiddenCount) return session;
				hidden = at;
			}
			if (hidden >= session.hiddenCount) return session;
			return settleShown(session, { ...session, hiddenCount: hidden });
		});
	}

	// --- Internals: sends ---

	#outboxEntry(
		entry: SessionEntry,
		kind: OutboxKind,
		parts: readonly PromptMessagePart[],
		clientId = createMessageId(),
	): OutboxEntry {
		return {
			clientId,
			sessionId: entry.state.sessionId,
			kind,
			createdAt: Date.now(),
			parts,
			status: "pending",
		};
	}

	#addOutbox(
		entry: SessionEntry,
		kind: OutboxKind,
		parts: readonly PromptMessagePart[],
	): OutboxEntry {
		const outbox = this.#outboxEntry(entry, kind, parts);
		this.#update(entry, (session) => ({ ...session, outbox: [...session.outbox, outbox] }));
		return outbox;
	}

	#removeOutbox(entry: SessionEntry, clientId: string): void {
		entry.commandsInFlight = entry.commandsInFlight.filter((id) => id !== clientId);
		this.#update(entry, (session) =>
			session.outbox.some((item) => item.clientId === clientId)
				? { ...session, outbox: session.outbox.filter((item) => item.clientId !== clientId) }
				: session,
		);
	}

	/**
	 * Runs `send` once the session's sends made before it have left; the
	 * chain's link ends when it settles, or `left` (when given) resolves.
	 */
	#chain<T>(entry: SessionEntry, send: () => Promise<T>, left?: Promise<void>): Promise<T> {
		const request = entry.sendChain.then(send);
		const link = left ? Promise.race([request, left]) : request;
		entry.sendChain = link.catch(() => undefined);
		return request;
	}

	#sendPrompt(
		entry: SessionEntry,
		clientId: string,
		parts: readonly PromptMessagePart[],
		options: PromptSendOptions,
		sender: KiloPromptSender,
	): Promise<void> {
		// Shown running at once: a status read answered before the server runs the turn is superseded.
		this.#setRunning(entry, true);
		let leave!: () => void;
		const left = new Promise<void>((resolve) => {
			leave = resolve;
		});
		let kind: OutboxKind = "prompt";
		const request = this.#chain(
			entry,
			() =>
				sender(
					{ sessionId: entry.state.sessionId, messageId: clientId, parts, options },
					(departure) => {
						if (departure === "command") {
							kind = "command";
							entry.commandsInFlight.push(clientId);
							this.#update(entry, (session) => ({
								...session,
								outbox: session.outbox.map((item) =>
									item.clientId === clientId ? { ...item, kind: "command" } : item,
								),
							}));
							void delay(SEQUENCE_HANDOFF_MS).then(leave);
						}
					},
				),
			left,
		);
		return request.then(
			() => {
				if (kind !== "command") return;
				// A command that ran without prompting leaves nothing to admit it, and may never run a turn.
				this.#removeOutbox(entry, clientId);
				this.#scheduleSync(entry);
			},
			(error: unknown) => {
				if (kind === "command") {
					this.#removeOutbox(entry, clientId);
				} else {
					this.#update(entry, (session) => ({
						...session,
						outbox: session.outbox.map((item) =>
							item.clientId === clientId ? { ...item, status: "failed", error } : item,
						),
					}));
				}
				this.#setStatus(entry, { running: false, runState: { type: "error", error } });
				throw error;
			},
		);
	}
}

const DELTAS = new Set([
	"session.text.delta",
	"session.reasoning.delta",
	"session.tool.input.delta",
	"session.compaction.delta",
]);

const isDelta = (event: KiloEventFrame) => DELTAS.has(event.type);
