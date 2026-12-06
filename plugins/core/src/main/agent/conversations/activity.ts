import type { DomainObjectEventName, DomainObjectEventPayload } from "@kilo-desktop/kernel";

import {
	hasKiloDesktopSessionMetadata,
	readWorkSessionIdFromMetadata,
	readWorkspaceFoldersFromMetadata,
	readWorkspaceIdFromMetadata,
	readWorktreeBranchFromMetadata,
	type ChatActivity,
	type ChatError,
	type ChatStatus,
	type ChatSummary,
	type Chats,
} from "../../../contracts";

/**
 * Chat activity as pure functions over every chat the server has mentioned —
 * this app's, other clients' and chats known only from an event — ported from
 * origin's session-activity logic. What other plugins see is `publishChats`:
 * this app's root chats and their subagents.
 */

export type ChatActivityState = ChatActivity;
export type { ChatActivity };

/** A Kilo session as the server reports it (list rows, `session.*` event info). */
export interface ChatInfo {
	readonly id: string;
	readonly title: string;
	readonly parentId: string | null;
	readonly directory: string | null;
	readonly metadata: unknown;
	readonly createdAt: number;
	readonly updatedAt: number;
	readonly archivedAt?: number;
}

export interface ChatRecord {
	readonly info?: ChatInfo;
	readonly activity: ChatActivity;
	/** The directory the server's events about this chat came from. */
	readonly directory?: string;
	/** Labels of pending permissions keyed by request id (internal; first active id is published). */
	readonly permissionLabels?: Readonly<Record<string, string>> | undefined;
	/** Question texts of pending questions keyed by request id (internal; first active id is published). */
	readonly questionTexts?: Readonly<Record<string, string>> | undefined;
	/** Recent assistant message ids for this chat, so text parts update `lastSummary` only for replies. */
	readonly assistantMessageIds?: readonly string[] | undefined;
}

export type ChatRecords = Readonly<Record<string, ChatRecord>>;

/** One event from the server's global stream. */
export interface KiloEvent {
	readonly type: string;
	readonly properties: Readonly<Record<string, unknown>>;
	readonly directory?: string | undefined;
}

export const IDLE: ChatActivity = {
	status: "idle",
	pendingPermissionIds: [],
	pendingQuestionIds: [],
};

const asRecord = (value: unknown): Record<string, unknown> | undefined =>
	typeof value === "object" && value !== null ? (value as Record<string, unknown>) : undefined;

const asString = (value: unknown): string | undefined =>
	typeof value === "string" && value.length > 0 ? value : undefined;

const asNumber = (value: unknown): number | undefined =>
	typeof value === "number" && Number.isFinite(value) ? value : undefined;

const asStatus = (value: unknown): ChatStatus | undefined =>
	value === "busy" || value === "retry" || value === "idle" ? value : undefined;

const isWorking = (status: ChatStatus | undefined) => status === "busy" || status === "retry";

export function needsAttention(activity: ChatActivity): boolean {
	return activity.pendingPermissionIds.length > 0 || activity.pendingQuestionIds.length > 0;
}

/** Reads a Kilo session object; undefined when it isn't one. */
export function readChatInfo(value: unknown): ChatInfo | undefined {
	const raw = asRecord(value);
	const id = asString(raw?.id);
	const time = asRecord(raw?.time);
	const createdAt = asNumber(time?.created);
	if (!raw || !id || createdAt === undefined) return undefined;
	const archivedAt = asNumber(time?.archived);
	return {
		id,
		title: typeof raw.title === "string" ? raw.title : "",
		parentId: asString(raw.parentID) ?? null,
		directory: asString(raw.directory) ?? null,
		metadata: raw.metadata ?? null,
		createdAt,
		updatedAt: asNumber(time?.updated) ?? createdAt,
		...(archivedAt !== undefined ? { archivedAt } : {}),
	};
}

export function sameInfo(a: ChatInfo | undefined, b: ChatInfo): boolean {
	return (
		a !== undefined &&
		a.title === b.title &&
		a.parentId === b.parentId &&
		a.directory === b.directory &&
		a.createdAt === b.createdAt &&
		a.updatedAt === b.updatedAt &&
		a.archivedAt === b.archivedAt &&
		JSON.stringify(a.metadata) === JSON.stringify(b.metadata)
	);
}

/** The `code` of a provider error body: `{ error: { code } }` or `{ code }`. */
function responseCode(body: unknown): string | undefined {
	if (typeof body !== "string") return undefined;
	try {
		const parsed = asRecord(JSON.parse(body));
		return asString(asRecord(parsed?.error)?.code) ?? asString(parsed?.code);
	} catch {
		return undefined;
	}
}

function readError(value: unknown): ChatError | undefined {
	const error = asRecord(value);
	const name = asString(error?.name);
	if (!name || name === "MessageAbortedError") return undefined;
	const data = asRecord(error?.data);
	const message = asString(data?.message) ?? asString(error?.message) ?? name;
	const status = typeof data?.statusCode === "number" ? data.statusCode : undefined;
	const code = responseCode(data?.responseBody);
	const url = asString(asRecord(data?.metadata)?.url);
	return {
		name,
		message,
		...(status === undefined ? {} : { status }),
		...(code === undefined ? {} : { code }),
		...(url === undefined ? {} : { url }),
	};
}

function withRecord(
	chats: ChatRecords,
	chatId: string,
	change: (record: ChatRecord) => ChatRecord | null,
): ChatRecords {
	const before = chats[chatId] ?? { activity: IDLE };
	const after = change(before);
	return after && after !== before ? { ...chats, [chatId]: after } : chats;
}

const withActivity = (
	chats: ChatRecords,
	chatId: string,
	change: (activity: ChatActivity) => ChatActivity | null,
) =>
	withRecord(chats, chatId, (record) => {
		const activity = change(record.activity);
		return activity ? { ...record, activity } : null;
	});

type PendingKey = "pendingPermissionIds" | "pendingQuestionIds";

const MAX_SUMMARY_LENGTH = 96;
const MAX_ASSISTANT_MESSAGE_IDS = 12;

function clipLine(value: string, max = MAX_SUMMARY_LENGTH): string | undefined {
	const singleLine = value.replace(/\s+/g, " ").trim();
	if (!singleLine) return undefined;
	return singleLine.length > max ? `${singleLine.slice(0, max - 1)}…` : singleLine;
}

function shortPath(raw: string): string {
	const normalized = raw.replaceAll("\\", "/").replace(/\/+$/, "");
	const parts = normalized.split("/").filter(Boolean);
	if (parts.length <= 3) return parts.join("/") || raw;
	return parts.slice(-3).join("/");
}

/** Concise label for a pending permission request, e.g. `bash: pnpm test`. */
export function formatPermissionSummary(
	permission: unknown,
	patterns: unknown,
): string | undefined {
	const name = asString(permission);
	const list = Array.isArray(patterns)
		? patterns.filter(
				(entry): entry is string => typeof entry === "string" && entry.trim().length > 0,
			)
		: [];
	const first = list[0]?.trim();
	if (name && first && first !== "*") {
		return clipLine(`${name}: ${first}`, 64);
	}
	return name ? clipLine(name, 64) : first ? clipLine(first, 64) : undefined;
}

/** Concise text for a pending question request. */
export function formatQuestionSummary(questions: unknown): string | undefined {
	if (!Array.isArray(questions) || questions.length === 0) return undefined;
	const first = asRecord(questions[0]);
	const raw = asString(first?.question) ?? asString(first?.header);
	return raw ? clipLine(raw) : undefined;
}

function formatToolAction(part: Record<string, unknown>): string | undefined {
	const state = asRecord(part.state);
	const status = asString(state?.status);
	if (status !== "running" && status !== "pending") return undefined;
	const tool = asString(part.tool)?.toLowerCase() ?? "";
	const input = asRecord(state?.input);
	const title = asString(state?.title);
	const pathValue =
		asString(input?.filePath) ??
		asString(input?.path) ??
		asString(input?.file_path) ??
		asString(input?.target);
	if ((tool === "edit" || tool === "apply_patch") && pathValue) {
		return clipLine(`Editing ${shortPath(pathValue)}`);
	}
	if (tool === "write" && pathValue) {
		return clipLine(`Writing ${shortPath(pathValue)}`);
	}
	if (tool === "read" && pathValue) {
		return clipLine(`Reading ${shortPath(pathValue)}`);
	}
	if (tool === "bash") {
		const cmd = asString(input?.description) ?? asString(input?.command);
		if (cmd) return clipLine(`Running ${cmd}`);
		return "Running command";
	}
	if (tool === "grep" || tool === "glob" || tool === "list" || tool === "codebase_search") {
		const query = asString(input?.pattern) ?? asString(input?.query);
		return query ? clipLine(`Searching ${query}`) : "Searching codebase";
	}
	if (tool === "websearch" || tool === "webfetch") {
		const query = asString(input?.query) ?? asString(input?.url);
		return query ? clipLine(`Searching ${query}`) : "Searching web";
	}
	if (tool === "task") {
		const desc = asString(input?.description);
		return desc ? clipLine(desc) : "Running subagent";
	}
	if (title) return clipLine(title);
	return tool ? clipLine(`Running ${tool}`) : undefined;
}

function formatAssistantSummary(text: unknown): string | undefined {
	if (typeof text !== "string") return undefined;
	for (const rawLine of text.split(/\r?\n/)) {
		const cleaned = rawLine
			.replace(/^\s*#{1,6}\s+/, "")
			.replace(/^\s*[-*+]\s+/, "")
			.replace(/[`*_~]/g, "")
			.trim();
		if (cleaned.length > 0) return clipLine(cleaned);
	}
	return undefined;
}

function firstSummaryFor(
	ids: readonly string[],
	labels: Readonly<Record<string, string>> | undefined,
): string | undefined {
	if (!labels) return undefined;
	for (const id of ids) {
		const label = labels[id];
		if (label) return label;
	}
	return undefined;
}

function addPendingWithSummary(
	record: ChatRecord,
	key: PendingKey,
	id: string | undefined,
	summary: string | undefined,
): ChatRecord | null {
	if (!id) return null;
	const already = record.activity[key].includes(id);
	const ids = already ? record.activity[key] : [...record.activity[key], id];
	const mapKey = key === "pendingPermissionIds" ? "permissionLabels" : "questionTexts";
	const fieldKey =
		key === "pendingPermissionIds" ? "pendingPermissionLabel" : "pendingQuestionText";
	const currentMap = record[mapKey];
	const nextMap =
		summary && currentMap?.[id] !== summary ? { ...currentMap, [id]: summary } : currentMap;
	const nextSummary = firstSummaryFor(ids, nextMap);
	if (already && nextMap === currentMap && record.activity[fieldKey] === nextSummary) return null;
	return {
		...record,
		...(nextMap ? { [mapKey]: nextMap } : {}),
		activity: cleanActivity({
			...record.activity,
			[key]: ids,
			[fieldKey]: nextSummary,
		}),
	};
}

function removePendingWithSummary(
	record: ChatRecord,
	key: PendingKey,
	id: string | undefined,
): ChatRecord | null {
	if (!id || !record.activity[key].includes(id)) return null;
	const ids = record.activity[key].filter((pending) => pending !== id);
	const mapKey = key === "pendingPermissionIds" ? "permissionLabels" : "questionTexts";
	const fieldKey =
		key === "pendingPermissionIds" ? "pendingPermissionLabel" : "pendingQuestionText";
	const currentMap = record[mapKey];
	let nextMap = currentMap;
	if (currentMap && id in currentMap) {
		const { [id]: _removed, ...rest } = currentMap;
		nextMap = Object.keys(rest).length > 0 ? rest : undefined;
	}
	const nextSummary = firstSummaryFor(ids, nextMap);
	const { [mapKey]: _oldMap, ...recordWithoutMap } = record;
	return {
		...recordWithoutMap,
		...(nextMap ? { [mapKey]: nextMap } : {}),
		activity: cleanActivity({
			...record.activity,
			[key]: ids,
			[fieldKey]: nextSummary,
		}),
	};
}

function withoutError(activity: ChatActivity): ChatActivity {
	const { lastError: _lastError, ...rest } = activity;
	return rest;
}

function applyStatus(chats: ChatRecords, chatId: string, status: ChatStatus, now: number) {
	if (status === "idle" && !chats[chatId]) return chats;
	return withActivity(chats, chatId, (activity) => {
		const wasWorking = isWorking(activity.status);
		if (status !== "idle") {
			// workingSince survives busy <-> retry flips; only the idle -> working edge stamps it.
			if (wasWorking) {
				return activity.status === status ? null : { ...activity, status };
			}
			return cleanActivity({
				...withoutError(activity),
				status,
				workingSince: now,
				completedAt: undefined,
			});
		}
		if (!wasWorking) {
			return activity.status === "idle" && activity.currentAction === undefined
				? null
				: cleanActivity({ ...activity, status: "idle", currentAction: undefined });
		}
		return cleanActivity({
			...activity,
			status: "idle",
			workingSince: undefined,
			currentAction: undefined,
			completedAt: now,
		});
	});
}

/** Extracts the chat id an event targets, or undefined when the event has none. */
export function chatIdOfEvent(event: KiloEvent): string | undefined {
	const properties = event.properties;
	const direct =
		asString(properties.sessionID) ??
		asString(asRecord(properties.part)?.sessionID) ??
		asString(asRecord(properties.info)?.sessionID);
	if (direct) return direct;
	return event.type.startsWith("session.") ? asString(asRecord(properties.info)?.id) : undefined;
}

/** One server event applied; the same object back when it changes nothing. */
export function applyKiloEvent(chats: ChatRecords, event: KiloEvent, now: number): ChatRecords {
	const chatId = chatIdOfEvent(event);
	const next = applyToActivity(chats, event, chatId, now);
	if (!event.directory || !chatId || !next[chatId]) return next;
	const directory = event.directory;
	return withRecord(next, chatId, (record) =>
		record.directory === directory ? null : { ...record, directory },
	);
}

function applyToActivity(
	chats: ChatRecords,
	event: KiloEvent,
	chatId: string | undefined,
	now: number,
): ChatRecords {
	const properties = event.properties;
	switch (event.type) {
		case "permission.asked":
		case "permission.v2.asked": {
			if (!chatId) return chats;
			const summary = formatPermissionSummary(properties.permission, properties.patterns);
			return withRecord(chats, chatId, (record) =>
				addPendingWithSummary(record, "pendingPermissionIds", asString(properties.id), summary),
			);
		}
		case "permission.replied":
		case "permission.v2.replied":
			return chatId
				? withRecord(chats, chatId, (record) =>
						removePendingWithSummary(
							record,
							"pendingPermissionIds",
							asString(properties.requestID),
						),
					)
				: chats;
		case "question.asked":
		case "question.v2.asked": {
			if (!chatId) return chats;
			const summary = formatQuestionSummary(properties.questions);
			return withRecord(chats, chatId, (record) =>
				addPendingWithSummary(record, "pendingQuestionIds", asString(properties.id), summary),
			);
		}
		case "question.replied":
		case "question.v2.replied":
		case "question.rejected":
		case "question.v2.rejected":
			return chatId
				? withRecord(chats, chatId, (record) =>
						removePendingWithSummary(record, "pendingQuestionIds", asString(properties.requestID)),
					)
				: chats;
		case "message.updated": {
			const info = asRecord(properties.info);
			const messageId = asString(info?.id);
			const targetChatId = asString(info?.sessionID) ?? chatId;
			if (!targetChatId || !messageId || info?.role !== "assistant") return chats;
			if (!chats[targetChatId]) return chats;
			return withRecord(chats, targetChatId, (record) => {
				const ids = record.assistantMessageIds ?? [];
				if (ids.includes(messageId)) return null;
				const nextIds = [...ids, messageId].slice(-MAX_ASSISTANT_MESSAGE_IDS);
				return { ...record, assistantMessageIds: nextIds };
			});
		}
		case "message.part.updated": {
			const part = asRecord(properties.part);
			const targetChatId = asString(part?.sessionID) ?? chatId;
			if (!part || !targetChatId || !chats[targetChatId]) return chats;
			if (part.type === "tool") {
				const action = formatToolAction(part);
				if (!action) return chats;
				return withActivity(chats, targetChatId, (activity) =>
					activity.currentAction === action ? null : { ...activity, currentAction: action },
				);
			}
			if (part.type === "text" && !part.synthetic && !part.ignored) {
				const messageId = asString(part.messageID);
				const record = chats[targetChatId];
				if (!messageId || !record?.assistantMessageIds?.includes(messageId)) return chats;
				const summary = formatAssistantSummary(part.text);
				if (!summary) return chats;
				return withActivity(chats, targetChatId, (activity) =>
					activity.lastSummary === summary ? null : { ...activity, lastSummary: summary },
				);
			}
			return chats;
		}
		case "session.status": {
			const status = asStatus(asRecord(properties.status)?.type);
			return chatId && status ? applyStatus(chats, chatId, status, now) : chats;
		}
		case "session.idle":
			return chatId ? applyStatus(chats, chatId, "idle", now) : chats;
		case "session.error": {
			const error = readError(properties.error);
			return chatId && error
				? withActivity(chats, chatId, (activity) => ({ ...activity, lastError: error }))
				: chats;
		}
		case "session.created":
		case "session.updated": {
			const info = readChatInfo(properties.info);
			if (!info) return chats;
			return withRecord(chats, info.id, (record) =>
				sameInfo(record.info, info) ? null : { ...record, info },
			);
		}
		case "session.deleted": {
			const id = chatId ?? asString(asRecord(properties.info)?.id);
			if (!id || !(id in chats)) return chats;
			const { [id]: _deleted, ...rest } = chats;
			return rest;
		}
		default:
			return chats;
	}
}

/**
 * A status read on (re)connect, without stamping `completedAt` (the finish
 * wasn't observed). Null when it changes nothing.
 */
export function applyHydratedStatus(
	activity: ChatActivity | undefined,
	statusType: string,
	now: number,
	options: { readonly skipBusyIfCompleted?: boolean } = {},
): ChatActivity | null {
	const status = asStatus(statusType);
	if (!status) return null;
	const wasWorking = isWorking(activity?.status);
	if (status === "idle") {
		if (!activity || !wasWorking) return null;
		return { ...activity, status: "idle", workingSince: undefined, currentAction: undefined };
	}
	// A live completion that raced this read keeps the observed idle state.
	if (options.skipBusyIfCompleted && activity?.completedAt !== undefined && !wasWorking) {
		return null;
	}
	if (activity && activity.status === status && wasWorking) return null;
	const base = activity ?? IDLE;
	return {
		...base,
		status,
		workingSince: wasWorking ? base.workingSince : now,
		completedAt: undefined,
	};
}

/** The server process went away: its turns ended and its prompts with them. */
export function resetActivity(chats: ChatRecords): ChatRecords {
	let next: Record<string, ChatRecord> | undefined;
	for (const [id, record] of Object.entries(chats)) {
		const { activity } = record;
		if (!isWorking(activity.status) && !needsAttention(activity)) continue;
		next ??= { ...chats };
		next[id] = {
			...record,
			permissionLabels: undefined,
			questionTexts: undefined,
			activity: cleanActivity({
				...activity,
				status: "idle",
				workingSince: undefined,
				currentAction: undefined,
				pendingPermissionIds: [],
				pendingQuestionIds: [],
				pendingPermissionLabel: undefined,
				pendingQuestionText: undefined,
			}),
		};
	}
	return next ?? chats;
}

function cleanActivity(activity: ChatActivity): ChatActivity {
	return Object.fromEntries(
		Object.entries(activity).filter(([, value]) => value !== undefined),
	) as ChatActivity;
}

/** The chat, its parent, … up to its root (or the first unknown or repeated ancestor). */
export function lineageOf(chats: ChatRecords, chatId: string): string[] {
	const lineage = [chatId];
	for (
		let parentId = chats[chatId]?.info?.parentId;
		parentId && !lineage.includes(parentId);
		parentId = chats[parentId]?.info?.parentId
	) {
		lineage.push(parentId);
	}
	return lineage;
}

/**
 * For each chat working or waiting on the user, the topmost ancestor whose
 * info is unknown: the next one to look up to learn whether it is this app's.
 */
export function chatsAwaitingLineage(chats: ChatRecords): string[] {
	const pending = new Set<string>();
	for (const [id, record] of Object.entries(chats)) {
		if (!isWorking(record.activity.status) && !needsAttention(record.activity)) continue;
		const top = lineageOf(chats, id).at(-1)!;
		if (!chats[top]?.info) pending.add(top);
	}
	return [...pending];
}

/** The root's info when the chat's lineage ends in one of this app's chats. */
function ownedRoot(chats: ChatRecords, chatId: string): ChatInfo | undefined {
	const lineage = lineageOf(chats, chatId);
	const root = chats[lineage.at(-1)!]?.info;
	return root && root.parentId === null && hasKiloDesktopSessionMetadata(root.metadata)
		? root
		: undefined;
}

const summaries = new WeakMap<ChatRecord, { root: ChatInfo; summary: ChatSummary }>();

function summarize(record: ChatRecord, info: ChatInfo, root: ChatInfo): ChatSummary {
	const cached = summaries.get(record);
	if (cached?.root === root) return cached.summary;
	const folders = readWorkspaceFoldersFromMetadata(info.metadata);
	// In the schema's key order: the kernel stores state parsed, and diffs compare JSON.
	const summary: ChatSummary = {
		id: info.id,
		title: info.title,
		directory: info.directory,
		parentId: info.parentId,
		workSessionId:
			readWorkSessionIdFromMetadata(info.metadata) ??
			readWorkSessionIdFromMetadata(root.metadata) ??
			null,
		workspaceId:
			readWorkspaceIdFromMetadata(info.metadata) ??
			readWorkspaceIdFromMetadata(root.metadata) ??
			null,
		worktreeBranch:
			readWorktreeBranchFromMetadata(info.metadata) ??
			readWorktreeBranchFromMetadata(root.metadata) ??
			null,
		workspaceFolders:
			folders.length > 0 ? folders : readWorkspaceFoldersFromMetadata(root.metadata),
		createdAt: info.createdAt,
		updatedAt: info.updatedAt,
		...(info.archivedAt !== undefined ? { archivedAt: info.archivedAt } : {}),
		activity: cleanActivity(record.activity),
	};
	summaries.set(record, { root, summary });
	return summary;
}

/** This app's chats and their subagents, as other plugins see them. */
export function publishChats(chats: ChatRecords): Record<string, ChatSummary> {
	const published: Record<string, ChatSummary> = {};
	for (const [id, record] of Object.entries(chats)) {
		if (!record.info) continue;
		const root = ownedRoot(chats, id);
		if (root) published[id] = summarize(record, record.info, root);
	}
	return published;
}

type ConversationEventName = DomainObjectEventName<typeof Chats>;
export type ConversationEvent = {
	[TName in ConversationEventName]: {
		readonly name: TName;
		readonly payload: DomainObjectEventPayload<typeof Chats, TName>;
	};
}[ConversationEventName];

/**
 * The domain events between two published lists. Removals are not events
 * (only a server deletion is); turns and prompts only when `activity`.
 */
export function diffChats(
	before: Readonly<Record<string, ChatSummary>>,
	after: Readonly<Record<string, ChatSummary>>,
	options: { readonly activity: boolean },
): ConversationEvent[] {
	const events: ConversationEvent[] = [];
	for (const [id, chat] of Object.entries(after)) {
		const previous = before[id];
		if (!previous) events.push({ name: "created", payload: { chat } });
		else if (previous !== chat && JSON.stringify(previous) !== JSON.stringify(chat)) {
			events.push({ name: "updated", payload: { before: previous, after: chat } });
		} else continue;
		if (options.activity)
			events.push(...activityEvents(id, previous?.activity ?? IDLE, chat.activity));
	}
	return events;
}

function activityEvents(chatId: string, before: ChatActivity, after: ChatActivity) {
	const events: ConversationEvent[] = [];
	if (!isWorking(before.status) && isWorking(after.status)) {
		events.push({ name: "turn-started", payload: { chatId } });
	}
	if (isWorking(before.status) && !isWorking(after.status)) {
		events.push({
			name: "turn-ended",
			payload: { chatId, ...(after.lastError ? { error: after.lastError } : {}) },
		});
	}
	const missingFrom = (ids: readonly string[], other: readonly string[]) => {
		const present = new Set(other);
		return ids.filter((id) => !present.has(id));
	};
	const added = (key: PendingKey) => missingFrom(after[key], before[key]);
	const removed = (key: PendingKey) => missingFrom(before[key], after[key]);
	for (const permissionId of added("pendingPermissionIds")) {
		events.push({ name: "permission-requested", payload: { chatId, permissionId } });
	}
	for (const permissionId of removed("pendingPermissionIds")) {
		events.push({ name: "permission-resolved", payload: { chatId, permissionId } });
	}
	for (const questionId of added("pendingQuestionIds")) {
		events.push({ name: "question-requested", payload: { chatId, questionId } });
	}
	for (const questionId of removed("pendingQuestionIds")) {
		events.push({ name: "question-resolved", payload: { chatId, questionId } });
	}
	return events;
}
