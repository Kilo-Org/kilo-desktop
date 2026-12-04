import type {
	SessionMessageCompaction,
	SessionMessageIdle,
	SessionMessageInfo,
	SessionMessageUser,
} from "@kilocode/client";

import type { OutboxEntry, OutboxKind, SessionInteractions } from "../runtime/store/types";
import type { ActivityKind } from "../tools/tool-categories";
import { getToolDiffStats, type FileDiffStats } from "../tools/tool-diff-stats";
import { CODE_MODE_TOOL_NAME, expandCodeModeTool } from "./code-mode";
import {
	classifyPart,
	hasToolImages,
	isToolRunning,
	ownsPermission,
	partRef,
	partRefKey,
	pendingOwnership,
	showsPage,
	stepIdsOf,
	type AssistantContent,
	type AssistantStep,
	type AssistantTool,
	type PartClassifierOptions,
	type PartRef,
	type PartRole,
	type PendingOwnership,
} from "./timeline-parts";

/*
 * The transcript as rows, projected purely from a session's stored v2
 * messages, without React. Rows hold refs to parts
 * (`{ messageID, partID }`), never the parts themselves, so a streamed token
 * changes no row: a renderer reads the part it names from the store. Rows
 * change only when the structure does (a part starts showing, a tool settles,
 * a permission is asked), and `buildTimelineRows` hands back the previous
 * row object for every row whose data is unchanged, and the previous array
 * when nothing changed.
 *
 * A turn is a prompt and the model steps that answer it (or steps that answer
 * no loaded prompt: the oldest loaded history, the work after a compaction).
 * While a turn runs its parts show as they stream, grouped by kind; once it
 * settles everything before its final answer folds under one "Worked for"
 * disclosure (`TurnWorkFold`), except parts that stay actionable or are part
 * of the answer.
 */

/** One run of consecutive activity of one kind inside an `ActivityGroup`. */
export interface ActivitySegment {
	readonly kind: ActivityKind;
	readonly refs: readonly PartRef[];
	/** A part in it runs in the live turn (a tool call, reasoning still streaming). */
	readonly running: boolean;
	/** A pending permission asks for one of its calls. */
	readonly pendingPermission: boolean;
	/** A pending question form belongs to one of its calls. */
	readonly pendingQuestion: boolean;
	/** Lines its settled file edits changed (editing and writing kinds). */
	readonly diffStats: FileDiffStats | null;
}

interface RowBase {
	/** Stable across renders while the row shows the same thing. */
	readonly key: string;
	/** The turn the row belongs to: its prompt's id, or its first step's id. */
	readonly turnId: string;
}

export type OutboxStatus = OutboxEntry["status"];

export interface UserMessageRow extends RowBase {
	readonly type: "UserMessage";
	/** The stored message, or the pending prompt's client id (its message id once admitted). */
	readonly messageID: string;
	/** Set while the prompt waits for the server to admit it. */
	readonly outbox?:
		| { readonly clientId: string; readonly kind: OutboxKind; readonly status: OutboxStatus }
		| undefined;
}

export interface TurnWorkFoldRow extends RowBase {
	readonly type: "TurnWorkFold";
	readonly children: readonly FoldedRow[];
	/** The person stopped the turn. */
	readonly interrupted: boolean;
	readonly startedAt: number;
	/** When its last step completed; unset for a turn stopped mid-step. */
	readonly completedAt: number | undefined;
}

export interface ActivityGroupRow extends RowBase {
	readonly type: "ActivityGroup";
	readonly segments: readonly ActivitySegment[];
}

export interface DelegationGroupRow extends RowBase {
	readonly type: "DelegationGroup";
	readonly refs: readonly PartRef[];
}

export interface AssistantTextRow extends RowBase {
	readonly type: "AssistantText";
	readonly ref: PartRef;
}

/** A tool on its own row: actionable (plan card, sign-in, MCP App) or a page in place. */
export interface StandaloneToolRow extends RowBase {
	readonly type: "StandaloneTool";
	readonly ref: PartRef;
}

/** Part of the answer from inside a settled turn's fold, shown right below it. */
export interface HoistedPartRow extends RowBase {
	readonly type: "HoistedPart";
	readonly ref: PartRef;
	/** An `html_render` page, or the images a tool returned. */
	readonly content: "page" | "images";
}

/**
 * How a turn ended badly: it failed (`text` says why), or the person stopped
 * it. A stopped turn with a work fold says so on the fold instead.
 */
export interface ErrorRow extends RowBase {
	readonly type: "Error";
	readonly outcome: "failed" | "interrupted";
	readonly text?: string | undefined;
}

export interface CompactionRow extends RowBase {
	readonly type: "Compaction";
	/** The stored compaction, or the pending one's client id. */
	readonly messageID: string;
	readonly status: SessionMessageCompaction["status"] | "pending" | "failed-to-send";
}

/** Separates a turn from the one before it. */
export interface TurnDividerRow extends RowBase {
	readonly type: "TurnDivider";
}

export type FoldedRow =
	| ActivityGroupRow
	| DelegationGroupRow
	| AssistantTextRow
	| StandaloneToolRow;

export type TimelineRow =
	| UserMessageRow
	| TurnWorkFoldRow
	| FoldedRow
	| HoistedPartRow
	| ErrorRow
	| CompactionRow
	| TurnDividerRow;

export interface TimelineInput {
	/** The session's loaded messages in transcript order (`ChatSession.messages`). */
	readonly messages: readonly SessionMessageInfo[];
	/** How many of the oldest messages are not shown yet (`ChatSession.hiddenCount`). */
	readonly hiddenCount?: number | undefined;
	/** What was sent and not admitted yet (`ChatSession.outbox`). */
	readonly outbox?: readonly OutboxEntry[] | undefined;
	readonly interactions?: SessionInteractions | undefined;
	/** A staged revert's boundary: it and everything after it are hidden. */
	readonly revertBoundary?: string | undefined;
	/** The session runs: its latest turn is live. */
	readonly running?: boolean | undefined;
}

export interface TimelineOptions extends PartClassifierOptions {
	/** The rows of the previous build, whose unchanged rows are handed back. */
	readonly previous?: readonly TimelineRow[] | undefined;
}

type Assistant = AssistantStep;
type User = SessionMessageUser;

interface Turn {
	readonly type: "turn";
	readonly id: string;
	readonly createdAt: number;
	readonly head: User | undefined;
	readonly steps: Assistant[];
	idle: SessionMessageIdle | undefined;
}

type Block =
	| Turn
	| {
			readonly type: "compaction";
			readonly createdAt: number;
			readonly message: SessionMessageCompaction;
	  }
	| { readonly type: "outbox"; readonly createdAt: number; readonly entry: OutboxEntry };

/** The messages the transcript shows: past the hidden ones, before a staged revert. */
export function shownMessages(input: TimelineInput): readonly SessionMessageInfo[] {
	const hidden = input.hiddenCount ?? 0;
	let end = input.messages.length;
	if (input.revertBoundary) {
		const at = input.messages.findIndex((message) => message.id === input.revertBoundary);
		if (at >= 0) end = at;
	}
	return hidden > 0 || end < input.messages.length
		? input.messages.slice(Math.min(hidden, end), end)
		: input.messages;
}

/** Messages as turns and compactions. Kilo's own context (notes, switches) is skipped. */
function blocksOf(messages: readonly SessionMessageInfo[]): Block[] {
	const blocks: Block[] = [];
	let turn: Turn | undefined;
	for (const message of messages) {
		if (message.type === "user") {
			turn = {
				type: "turn",
				id: message.id,
				createdAt: message.time.created,
				head: message,
				steps: [],
				idle: undefined,
			};
			blocks.push(turn);
		} else if (message.type === "assistant") {
			if (!turn) {
				turn = {
					type: "turn",
					id: message.id,
					createdAt: message.time.created,
					head: undefined,
					steps: [],
					idle: undefined,
				};
				blocks.push(turn);
			}
			turn.steps.push(message);
		} else if (message.type === "idle") {
			if (turn && turn.steps.length > 0) turn.idle = message;
		} else if (message.type === "compaction") {
			blocks.push({ type: "compaction", createdAt: message.time.created, message });
			turn = undefined;
		}
	}
	return blocks;
}

/** Server blocks in their order, pending sends placed by time. */
function withOutbox(blocks: Block[], outbox: readonly OutboxEntry[]): Block[] {
	if (outbox.length === 0) return blocks;
	const pending = [...outbox]
		.sort((left, right) => left.createdAt - right.createdAt)
		.map((entry): Block => ({ type: "outbox", createdAt: entry.createdAt, entry }));
	const merged: Block[] = [];
	let next = 0;
	for (const block of blocks) {
		while (next < pending.length && pending[next]!.createdAt < block.createdAt) {
			merged.push(pending[next]!);
			next += 1;
		}
		merged.push(block);
	}
	return [...merged, ...pending.slice(next)];
}

/** A shown part with what the grouping reads about it. */
interface Item {
	readonly ref: PartRef;
	readonly part: AssistantContent;
	readonly role: PartRole;
	readonly step: Assistant;
	/** The parent Code Mode `execute` tool, when `part` was expanded from its script. */
	readonly parentExecute?: AssistantTool | undefined;
}

/** What one turn's grouping reads beyond its parts. */
interface TurnContext {
	readonly turnId: string;
	readonly live: boolean;
	readonly ownership: PendingOwnership | undefined;
	readonly stepIds: ReadonlySet<string>;
	/** The turn's last asking call, which owns questions that name no call. */
	readonly lastAskId: string | undefined;
}

function itemsOf(steps: readonly Assistant[], options: PartClassifierOptions): Item[] {
	const items: Item[] = [];
	for (const step of steps) {
		step.content.forEach((part, index) => {
			if (part.type === "tool" && part.name === CODE_MODE_TOOL_NAME) {
				const expanded = expandCodeModeTool(part);
				if (expanded.length === 1 && expanded[0] === part) {
					const role = classifyPart(part, options);
					if (role) items.push({ ref: partRef(step.id, part, index), part, role, step });
				} else {
					expanded.forEach((subTool, subIndex) => {
						const role = classifyPart(subTool, options);
						if (role) {
							items.push({
								ref: partRef(step.id, subTool, index, subIndex),
								part: subTool,
								role,
								step,
								parentExecute: part,
							});
						}
					});
				}
				return;
			}
			const role = classifyPart(part, options);
			if (role) items.push({ ref: partRef(step.id, part, index), part, role, step });
		});
	}
	return items;
}

const isReasoningRunning = (item: Item): boolean => {
	if (item.part.type !== "reasoning" || item.step.time.completed) return false;
	return item.part.time
		? !item.part.time.completed
		: item.ref.index === item.step.content.length - 1;
};

const isItemRunning = (item: Item, context: TurnContext): boolean =>
	context.live && (item.part.type === "tool" ? isToolRunning(item.part) : isReasoningRunning(item));

const ownsPendingQuestion = (item: Item, context: TurnContext): boolean => {
	if (item.part.type !== "tool" || !context.ownership) return false;
	if (context.ownership.questions.has(item.part.id)) return true;
	return (
		context.live && context.ownership.unownedQuestions > 0 && context.lastAskId === item.part.id
	);
};

const ownsPendingPermission = (item: Item, context: TurnContext): boolean =>
	item.part.type === "tool" &&
	context.ownership !== undefined &&
	ownsPermission(context.ownership, item.part.id, context.stepIds, item.parentExecute);

const addStats = (left: FileDiffStats | null, right: FileDiffStats | null) =>
	!left
		? right
		: !right
			? left
			: { added: left.added + right.added, removed: left.removed + right.removed };

/**
 * A group's segments. Once the turn has moved past the group (`followed`:
 * text or other rows come after it) nothing in it runs any more, whatever
 * its parts still report.
 */
function segmentsOf(
	items: readonly Item[],
	context: TurnContext,
	followed: boolean,
): ActivitySegment[] {
	const segments: ActivitySegment[] = [];
	for (const item of items) {
		if (item.role.type !== "activity") continue;
		const kind = item.role.kind;
		const running = !followed && isItemRunning(item, context);
		const pendingPermission = ownsPendingPermission(item, context);
		const pendingQuestion = ownsPendingQuestion(item, context);
		const diffStats =
			(kind === "editing" || kind === "writing") && item.part.type === "tool"
				? getToolDiffStats(item.part)
				: null;
		const last = segments.at(-1);
		if (last?.kind === kind) {
			segments[segments.length - 1] = {
				kind,
				refs: [...last.refs, item.ref],
				running: last.running || running,
				pendingPermission: last.pendingPermission || pendingPermission,
				pendingQuestion: last.pendingQuestion || pendingQuestion,
				diffStats: addStats(last.diffStats, diffStats),
			};
		} else {
			segments.push({
				kind,
				refs: [item.ref],
				running,
				pendingPermission,
				pendingQuestion,
				diffStats,
			});
		}
	}
	return segments;
}

/**
 * Parts in order as rows: consecutive activity (across steps) in one
 * `ActivityGroup`, consecutive subagent calls in one `DelegationGroup`,
 * everything else on its own row. `invisible` parts sit in place without
 * splitting a group (a settled turn's pages, shown below its fold).
 */
function groupInline(
	items: readonly Item[],
	context: TurnContext,
	invisible: ReadonlySet<Item> = new Set(),
): FoldedRow[] {
	const rows: FoldedRow[] = [];
	let activity: Item[] = [];
	let delegation: Item[] = [];
	const flush = (followed: boolean) => {
		if (activity.length > 0) {
			rows.push({
				type: "ActivityGroup",
				key: `activity:${partRefKey(activity[0]!.ref)}`,
				turnId: context.turnId,
				segments: segmentsOf(activity, context, followed),
			});
			activity = [];
		}
		if (delegation.length > 0) {
			rows.push({
				type: "DelegationGroup",
				key: `delegation:${partRefKey(delegation[0]!.ref)}`,
				turnId: context.turnId,
				refs: delegation.map((item) => item.ref),
			});
			delegation = [];
		}
	};
	for (const item of items) {
		if (invisible.has(item)) continue;
		const { role, ref } = item;
		if (role.type === "activity") {
			if (delegation.length > 0) flush(true);
			activity.push(item);
		} else if (role.type === "delegation") {
			if (activity.length > 0) flush(true);
			delegation.push(item);
		} else {
			flush(true);
			rows.push(
				role.type === "text"
					? { type: "AssistantText", key: `text:${partRefKey(ref)}`, turnId: context.turnId, ref }
					: { type: "StandaloneTool", key: `tool:${partRefKey(ref)}`, turnId: context.turnId, ref },
			);
		}
	}
	flush(false);
	return rows;
}

const isFoldableWork = (item: Item) =>
	item.role.type === "activity" || item.role.type === "delegation";

/**
 * Where a settled turn's fold ends: before its final answer (the last text
 * with no work after it; a turn that ends in work has none) and before its
 * first standalone tool, which stays actionable. Returns -1 when nothing
 * shown would fold.
 */
function foldEnd(items: readonly Item[]): number {
	let finalText = -1;
	for (let index = items.length - 1; index >= 0; index -= 1) {
		const item = items[index]!;
		if (item.role.type === "text") {
			finalText = index;
			break;
		}
		if (isFoldableWork(item)) break;
	}
	const beforeAnswer = finalText >= 0 ? items.slice(0, finalText) : items;
	if (!beforeAnswer.some((item) => item.role.type === "text" || isFoldableWork(item))) return -1;
	const firstStandalone = items.findIndex((item) => item.role.type === "standalone");
	const end = finalText >= 0 ? finalText : items.length;
	return firstStandalone >= 0 ? Math.min(end, firstStandalone) : end;
}

/** Turns stopped by tool calls the model never got to answer: a completed plan exit ends a turn by design. */
const endsBetweenSteps = (step: Assistant): boolean =>
	step.finish === "tool-calls" &&
	!step.content.some(
		(item) =>
			item.type === "tool" && item.name === "plan_exit" && item.state.status === "completed",
	);

interface TurnOutcome {
	readonly failed: string | undefined;
	readonly interrupted: boolean;
}

function turnOutcome(turn: Turn, live: boolean, latest: boolean): TurnOutcome {
	const last = turn.steps.at(-1);
	if (!last) return { failed: undefined, interrupted: false };
	const error = last.error ?? (turn.idle?.outcome === "failed" ? turn.idle.error : undefined);
	if (error) return { failed: error.message, interrupted: false };
	if (live) return { failed: undefined, interrupted: false };
	const interrupted =
		turn.idle?.outcome === "interrupted" ||
		!last.time.completed ||
		// Only the latest turn: an earlier one may end on tool calls when a
		// queued prompt took over the loop.
		(latest && !turn.idle && endsBetweenSteps(last));
	return { failed: undefined, interrupted };
}

function turnRows(
	turn: Turn,
	live: boolean,
	latest: boolean,
	interactions: SessionInteractions | undefined,
	options: PartClassifierOptions,
): TimelineRow[] {
	const rows: TimelineRow[] = [];
	const turnId = turn.id;
	if (turn.head)
		rows.push({
			type: "UserMessage",
			key: `user:${turn.head.id}`,
			turnId,
			messageID: turn.head.id,
		});
	const items = itemsOf(turn.steps, options);
	const context: TurnContext = {
		turnId,
		live,
		ownership: interactions ? pendingOwnership(interactions) : undefined,
		stepIds: stepIdsOf(turn.steps),
		lastAskId: items.findLast(
			(item) => item.role.type === "activity" && item.role.kind === "asking",
		)?.ref.partID,
	};
	const outcome = turnOutcome(turn, live, latest);
	const end = live ? -1 : foldEnd(items);
	if (end < 0) {
		rows.push(...groupInline(items, context));
	} else {
		const folded = items.slice(0, end);
		const pages = new Set(
			folded.filter(
				(item) => item.role.type === "page" && item.part.type === "tool" && showsPage(item.part),
			),
		);
		const last = turn.steps.at(-1)!;
		rows.push({
			type: "TurnWorkFold",
			key: `fold:${turnId}`,
			turnId,
			children: groupInline(folded, context, pages),
			interrupted: outcome.interrupted,
			startedAt: turn.createdAt,
			completedAt: last.time.completed,
		});
		for (const item of folded) {
			if (item.part.type !== "tool") continue;
			const content = pages.has(item) ? "page" : hasToolImages(item.part) ? "images" : undefined;
			if (content) {
				rows.push({
					type: "HoistedPart",
					key: `hoisted:${partRefKey(item.ref)}`,
					turnId,
					ref: item.ref,
					content,
				});
			}
		}
		rows.push(...groupInline(items.slice(end), context));
	}
	if (outcome.failed !== undefined) {
		rows.push({
			type: "Error",
			key: `error:${turnId}`,
			turnId,
			outcome: "failed",
			text: outcome.failed,
		});
	} else if (outcome.interrupted && end < 0) {
		rows.push({ type: "Error", key: `error:${turnId}`, turnId, outcome: "interrupted" });
	}
	return rows;
}

function outboxRow(entry: OutboxEntry): TimelineRow {
	if (entry.kind === "compaction") {
		return {
			type: "Compaction",
			key: `compaction:${entry.clientId}`,
			turnId: entry.clientId,
			messageID: entry.clientId,
			status: entry.status === "failed" ? "failed-to-send" : "pending",
		};
	}
	return {
		type: "UserMessage",
		key: `user:${entry.clientId}`,
		turnId: entry.clientId,
		messageID: entry.clientId,
		outbox: { clientId: entry.clientId, kind: entry.kind, status: entry.status },
	};
}

const turnDivider = (turnId: string): TimelineRow => ({
	type: "TurnDivider",
	key: `divider:${turnId}`,
	turnId,
});

/**
 * The transcript's rows. Pure: the same input gives equal rows, and with
 * `options.previous` every unchanged row (and the array, when nothing
 * changed) keeps its identity.
 */
export function buildTimelineRows(
	input: TimelineInput,
	options: TimelineOptions = {},
): readonly TimelineRow[] {
	const blocks = withOutbox(blocksOf(shownMessages(input)), input.outbox ?? []);
	let latestTurn: Turn | undefined;
	for (const block of blocks) if (block.type === "turn") latestTurn = block;
	const rows: TimelineRow[] = [];
	let first = true;
	for (const block of blocks) {
		if (block.type === "compaction") {
			rows.push({
				type: "Compaction",
				key: `compaction:${block.message.id}`,
				turnId: block.message.id,
				messageID: block.message.id,
				status: block.message.status,
			});
		} else if (block.type === "outbox") {
			// A pending prompt starts a turn: it shows the divider it will have once
			// admitted (same key), so nothing is inserted above it when it is.
			if (!first && block.entry.kind !== "compaction") {
				rows.push(turnDivider(block.entry.clientId));
			}
			rows.push(outboxRow(block.entry));
		} else {
			if (!first) rows.push(turnDivider(block.id));
			const latest = block === latestTurn;
			rows.push(
				...turnRows(block, latest && input.running === true, latest, input.interactions, options),
			);
		}
		first = false;
	}
	return options.previous ? reuseRows(rows, options.previous) : rows;
}

const sameValue = (left: unknown, right: unknown): boolean => {
	if (Object.is(left, right)) return true;
	if (typeof left !== "object" || typeof right !== "object" || !left || !right) return false;
	if (Array.isArray(left)) {
		return (
			Array.isArray(right) &&
			left.length === right.length &&
			left.every((value, index) => sameValue(value, right[index]))
		);
	}
	if (Array.isArray(right)) return false;
	const leftKeys = Object.keys(left);
	const rightRecord = right as Record<string, unknown>;
	return (
		leftKeys.length === Object.keys(right).length &&
		leftKeys.every((key) => sameValue((left as Record<string, unknown>)[key], rightRecord[key]))
	);
};

function indexRows(rows: readonly TimelineRow[], byKey: Map<string, TimelineRow>) {
	for (const row of rows) {
		byKey.set(row.key, row);
		if (row.type === "TurnWorkFold") indexRows(row.children, byKey);
	}
}

/** The previous row for `row` when it shows the same; a fold's children are reused one by one. */
function reuseRow<T extends TimelineRow>(row: T, previous: ReadonlyMap<string, TimelineRow>): T {
	const before = previous.get(row.key);
	const match = before?.type === row.type ? before : undefined;
	if (row.type !== "TurnWorkFold") return (match && sameValue(row, match) ? match : row) as T;
	const fold = match as TurnWorkFoldRow | undefined;
	// A settling turn's groups move into its new fold: they keep their rows.
	const children = reuseList(row.children, previous, fold?.children ?? []);
	if (
		fold &&
		children === fold.children &&
		row.interrupted === fold.interrupted &&
		row.startedAt === fold.startedAt &&
		row.completedAt === fold.completedAt
	) {
		return fold as T;
	}
	return (children === row.children ? row : { ...row, children }) as T;
}

function reuseList<T extends TimelineRow>(
	rows: readonly T[],
	previous: ReadonlyMap<string, TimelineRow>,
	previousList: readonly TimelineRow[],
): readonly T[] {
	let changed = rows.length !== previousList.length;
	const reused = rows.map((row, index) => {
		const next = reuseRow(row, previous);
		if (next !== previousList[index]) changed = true;
		return next;
	});
	return changed ? reused : (previousList as readonly T[]);
}

function reuseRows(
	rows: readonly TimelineRow[],
	previousRows: readonly TimelineRow[],
): readonly TimelineRow[] {
	const previous = new Map<string, TimelineRow>();
	indexRows(previousRows, previous);
	return reuseList(rows, previous, previousRows);
}
