import type { SessionInfo, SessionMessageInfo, SessionMessageUser } from "@kilocode/client";

import type { ChatActions, ComposerPrompt, ComposerPromptFile } from "../runtime/chat-actions";
import type { ChatStore } from "../runtime/store/chat-store";
import { useChatSessionId } from "../runtime/store/chat-session";
import { useSessionMessages, useSessionSlice } from "../runtime/store/hooks";

type SessionRevert = NonNullable<SessionInfo["revert"]>;

const revertOf = (info: SessionInfo | null): SessionRevert | undefined => info?.revert;

export const useRevertBoundaryId = (): string | undefined =>
	useSessionSlice(useChatSessionId(), (session) => revertOf(session.info)?.messageID, undefined);

/**
 * Primitive selectors (messageID / workspace) rather than one object selector:
 * the store compares by `Object.is`, so separate primitives notice
 * workspace-only updates without churn.
 */
export const useRevertWorkspace = (): SessionRevert["workspace"] | undefined =>
	useSessionSlice(useChatSessionId(), (session) => revertOf(session.info)?.workspace, undefined);

type FileDiff = NonNullable<SessionRevert["files"]>[number];

/**
 * The staged revert's file changes (`session.revert.files`), by reference —
 * stable because the store replaces `info.revert` only on revert events,
 * never on streaming deltas. Callers sum during render.
 */
export const useRevertDiffs = (): readonly FileDiff[] | undefined =>
	useSessionSlice(useChatSessionId(), (session) => revertOf(session.info)?.files, undefined);

/**
 * Whether any user turn at or after `messageId` changed files. Gates
 * RevertToHereButton so ranges without workspace changes keep the button
 * hidden. Boolean primitive — safe for `Object.is`.
 */
export const useRevertRangeHasFileChanges = (messageId: string): boolean =>
	useSessionSlice(
		useChatSessionId(),
		(session) => {
			const { indexById, lastChangedUserIndex } = fileChangeIndex(session.messages);
			const messageIndex = indexById.get(messageId);
			return messageIndex !== undefined && messageIndex <= lastChangedUserIndex;
		},
		false,
	);

/** What a user turn changed on disk, summed over its edits' diffs. */
export interface TurnFileChanges {
	readonly changed: boolean;
	readonly additions: number;
	readonly deletions: number;
}

const NO_CHANGES: TurnFileChanges = { changed: false, additions: 0, deletions: 0 };

const FILE_WRITING_TOOLS = new Set(["edit", "write", "patch"]);

const isFileDiff = (value: unknown): value is FileDiff =>
	typeof value === "object" &&
	value !== null &&
	typeof (value as FileDiff).additions === "number" &&
	typeof (value as FileDiff).deletions === "number";

/**
 * v2 keeps no per-prompt diff summary (v1's `summary.diffs`), so a turn's
 * changes are read from its steps: the completed `edit`/`write`/`patch`
 * calls, whose `metadata.files` (FileDiffInfo) carry the line counts. A
 * `write` reports no diff, so it marks the turn changed without adding lines.
 */
function turnFileChanges(
	messages: readonly SessionMessageInfo[],
	userIndex: number,
): TurnFileChanges {
	let changed = false;
	let additions = 0;
	let deletions = 0;
	for (let index = userIndex + 1; index < messages.length; index++) {
		const message = messages[index]!;
		if (message.type === "user") break;
		if (message.type !== "assistant") continue;
		for (const item of message.content) {
			if (item.type !== "tool" || item.state.status !== "completed") continue;
			if (!FILE_WRITING_TOOLS.has(item.name)) continue;
			changed = true;
			const files = item.state.metadata?.["files"];
			if (!Array.isArray(files)) continue;
			for (const diff of files) {
				if (!isFileDiff(diff)) continue;
				additions += diff.additions;
				deletions += diff.deletions;
			}
		}
	}
	return changed ? { changed, additions, deletions } : NO_CHANGES;
}

interface FileChangeIndex {
	readonly indexById: ReadonlyMap<string, number>;
	/** The last user message whose turn changed files; -1 when none did. */
	readonly lastChangedUserIndex: number;
	readonly changesByUserId: ReadonlyMap<string, TurnFileChanges>;
}

/*
 * Every user message asks this on every store update, so it is computed once
 * per transcript: scanning the rest of the thread per message made each
 * streamed token cost O(messages²).
 */
const fileChangeIndexes = new WeakMap<readonly SessionMessageInfo[], FileChangeIndex>();

function fileChangeIndex(messages: readonly SessionMessageInfo[]): FileChangeIndex {
	const cached = fileChangeIndexes.get(messages);
	if (cached) return cached;
	const indexById = new Map<string, number>();
	const changesByUserId = new Map<string, TurnFileChanges>();
	let lastChangedUserIndex = -1;
	messages.forEach((message, index) => {
		indexById.set(message.id, index);
		if (message.type !== "user") return;
		const changes = turnFileChanges(messages, index);
		changesByUserId.set(message.id, changes);
		if (changes.changed) lastChangedUserIndex = index;
	});
	const index = { indexById, lastChangedUserIndex, changesByUserId };
	fileChangeIndexes.set(messages, index);
	return index;
}

/**
 * Restores the conversation through the target user message: moves the
 * boundary forward to the next user message and stages its prompt into the
 * composer (the composer always holds the current boundary message's prompt),
 * or unreverts outright when the target is the last reverted user message.
 * Click-time read (no render subscription); no-op when no revert is pending;
 * throws on failure so callers can toast.
 */
export async function restoreThroughUserMessage({
	store,
	sessionId,
	actions,
	targetId,
}: {
	store: ChatStore;
	sessionId: string;
	actions: ChatActions | null;
	targetId: string;
}): Promise<void> {
	const session = store.getSession(sessionId);
	if (!session?.info?.revert?.messageID) return;
	const { messages } = session;
	const targetIndex = messages.findIndex((message) => message.id === targetId);
	if (targetIndex === -1) return;
	const next = messages
		.slice(targetIndex + 1)
		.find((message): message is SessionMessageUser => message.type === "user");
	if (next) {
		await store.revert(sessionId, next.id);
		await actions?.restorePrompt(userMessageToComposerPrompt(next));
	} else {
		await store.unrevert(sessionId);
		// Full undo clears text only — attachments added by an earlier restore
		// stay in the composer (deliberate divergence: the extension's
		// `unrevertSession` clears the entire prompt input including all
		// attachment kinds; desktop keeps all attachments).
		actions?.clearComposerText();
	}
}

type PromptFile = NonNullable<SessionMessageUser["files"]>[number];

/** A stored prompt file as the transcript shows it: a data URL (inline files) or its URI. */
const promptFileUrl = (file: PromptFile): string =>
	file.source.type === "uri"
		? file.source.uri
		: file.data.startsWith("data:")
			? file.data
			: `data:${file.mime};base64,${file.data}`;

const composerPromptFile = (file: PromptFile, id: string): ComposerPromptFile => ({
	id,
	name: file.name ?? "file",
	mime: file.mime,
	url: promptFileUrl(file),
});

/** A v2 user message's prompt (`text` and `files`) for the composer. */
export function userMessageToComposerPrompt(message: SessionMessageUser): ComposerPrompt {
	return {
		text: message.text.trim(),
		files: (message.files ?? []).map((file, index) =>
			composerPromptFile(file, `${message.id}:${index}`),
		),
	};
}

export type RevertedUserRow = {
	id: string;
	text: string;
	additions: number;
	deletions: number;
	hasDiffs: boolean;
};

/** One row per user message at or after the revert boundary, by transcript position. */
export function deriveRevertedUserRows(
	boundaryId: string | undefined,
	messages: readonly SessionMessageInfo[] | undefined,
): RevertedUserRow[] {
	if (boundaryId === undefined || !messages) return [];
	const boundaryIndex = messages.findIndex((message) => message.id === boundaryId);
	if (boundaryIndex === -1) return [];
	const { changesByUserId } = fileChangeIndex(messages);
	const rows: RevertedUserRow[] = [];
	for (const message of messages.slice(boundaryIndex)) {
		if (message.type !== "user") continue;
		const changes = changesByUserId.get(message.id) ?? NO_CHANGES;
		rows.push({
			id: message.id,
			text: message.text.trim(),
			additions: changes.additions,
			deletions: changes.deletions,
			hasDiffs: changes.changed,
		});
	}
	return rows;
}

/**
 * Row model for the pending revert's expanded message list. Subscribes to the
 * primitive boundary id and the transcript array (replaced only when a message
 * changes); the rows are derived during render.
 */
export const useRevertedUserRows = (): RevertedUserRow[] => {
	const boundaryId = useRevertBoundaryId();
	const messages = useSessionMessages(useChatSessionId());
	return deriveRevertedUserRows(boundaryId, messages);
};

/**
 * Whether `messageId` is strictly after the pending revert boundary in the
 * transcript. Uses position, not id comparison, so it holds for any id
 * scheme. Returns false when there is no pending revert.
 */
export const useIsAfterPendingBoundary = (pendingId: string | null, messageId: string): boolean =>
	useSessionSlice(
		useChatSessionId(),
		(session) => {
			if (pendingId === null) return false;
			const { indexById } = fileChangeIndex(session.messages);
			const pendingIndex = indexById.get(pendingId);
			const messageIndex = indexById.get(messageId);
			return (
				pendingIndex !== undefined && messageIndex !== undefined && messageIndex > pendingIndex
			);
		},
		false,
	);
