import type { ChatSummary } from "@kilo-desktop/plugin-core/contracts";

import {
	DEFAULT_WORK_SESSION_TITLE,
	type Pane,
	type WorkSession,
	type WorkSessionPanes,
} from "../../contracts";
import type { ChatsById } from "../attention/session-chats";
import type { PaneKinds } from "../shared/pane-kinds";
import type { ActivityTileKind, SubagentVisualState } from "./session-row-tiles";

export type AgentVisualState = "permission" | "question" | "working" | "error" | "unread" | "idle";

export interface SessionSubagentItem {
	readonly id: string;
	readonly parentChatId: string;
	readonly name: string;
	readonly state: SubagentVisualState;
	readonly statusText: string;
	readonly statusTone: "info" | "warning" | "muted" | "faint" | "destructive";
	readonly workingSince?: number | undefined;
	readonly updatedAt: number;
	readonly paneId?: string | undefined;
}

export interface SessionAgentItem {
	readonly id: string;
	readonly paneId?: string | undefined;
	readonly chatId?: string | undefined;
	readonly title: string;
	readonly tileKind: ActivityTileKind;
	readonly state: AgentVisualState;
	readonly subtitle: string | null;
	readonly subtitleTone: "warning" | "info" | "muted" | "faint" | "destructive";
	readonly workingSince?: number | undefined;
	readonly updatedAt?: number | undefined;
	readonly isDone: boolean;
	readonly subagents: readonly SessionSubagentItem[];
	/** A chat of the session that no pane shows: listed so it can be reopened. */
	readonly closed: boolean;
}

export interface SessionTabItem {
	readonly pane: Pane;
	readonly isRunning: boolean;
	readonly runningSince?: number | undefined;
	readonly isTerminal: boolean;
}

export interface ActivityTileItem {
	readonly key: string;
	readonly kind: ActivityTileKind;
	/** Stands for a closed chat: drawn dimmed. */
	readonly closed?: boolean | undefined;
}

export const agentTileKey = (agent: Pick<SessionAgentItem, "id">) => `agent:${agent.id}`;
export const tabTileKey = (pane: Pick<Pane, "id">) => `tab:${pane.id}`;

export interface FoldedSummarySegment {
	readonly text: string;
	readonly tone: "warning" | "info" | "muted" | "faint" | "destructive";
	readonly medium?: boolean | undefined;
}

export interface SessionRowModel {
	readonly agents: readonly SessionAgentItem[];
	readonly tabs: readonly SessionTabItem[];
	/** Folded tiles in priority order, keyed like the unfolded rows they expand into. */
	readonly activityTiles: readonly ActivityTileItem[];
	readonly foldedSummary: readonly FoldedSummarySegment[];
	readonly canUnfold: boolean;
}

export interface SessionRowChatIndex {
	readonly childrenByParent: ReadonlyMap<string, readonly ChatSummary[]>;
	readonly rootChatsByWorkSession: ReadonlyMap<string, readonly ChatSummary[]>;
}

/** Pre-indexes chats once per `chats` snapshot so rows avoid repeated full-store scans. */
export function indexChatsForSessionRows(chats: ChatsById): SessionRowChatIndex {
	const childrenByParent = new Map<string, ChatSummary[]>();
	const rootChatsByWorkSession = new Map<string, ChatSummary[]>();
	for (const summary of Object.values(chats)) {
		if (summary.parentId) {
			const list = childrenByParent.get(summary.parentId);
			if (list) list.push(summary);
			else childrenByParent.set(summary.parentId, [summary]);
		} else if (summary.workSessionId) {
			const roots = rootChatsByWorkSession.get(summary.workSessionId);
			if (roots) roots.push(summary);
			else rootChatsByWorkSession.set(summary.workSessionId, [summary]);
		}
	}
	return { childrenByParent, rootChatsByWorkSession };
}

const TILE_PRIORITY: Record<ActivityTileKind, number> = {
	permission: 0,
	question: 1,
	working: 2,
	"terminal-running": 3,
	error: 4,
	unread: 5,
	idle: 6,
};

function isWorkingChat(chat: ChatSummary): boolean {
	return chat.activity.status === "busy" || chat.activity.status === "retry";
}

function isAgentPane(pane: Pane, kinds: PaneKinds): boolean {
	if (pane.kind === "kilo.chat/subagent") return false;
	return kinds.layoutKindOf(pane.kind) === "agent" || pane.kind === "kilo.chat/agent";
}

function isTerminalPane(pane: Pane): boolean {
	return pane.kind === "kilo.terminal/terminal" || pane.kind.endsWith("/terminal");
}

function formatSubagentName(title: string): string {
	const trimmed = title.trim();
	if (!trimmed) return "subagent";
	return trimmed.replace(/\s*\(@[^)]+\)\s*$/, "").trim() || trimmed;
}

/**
 * The root chat's subagents in spawn order. The order never follows state, so
 * rows stay put while subagents start, ask, and finish.
 */
function collectSubagents(
	rootChatId: string,
	chats: ChatsById,
	childrenByParent: ReadonlyMap<string, readonly ChatSummary[]>,
	subagentPanesByChatId: ReadonlyMap<string, string>,
): SessionSubagentItem[] {
	const root = chats[rootChatId];
	const rootWorkingSince =
		root !== undefined && isWorkingChat(root) ? root.activity.workingSince : undefined;

	const descendants: ChatSummary[] = [];
	const seen = new Set<string>([rootChatId]);
	const queue = [...(childrenByParent.get(rootChatId) ?? [])];
	while (queue.length > 0) {
		const next = queue.shift()!;
		if (seen.has(next.id)) continue;
		seen.add(next.id);
		descendants.push(next);
		queue.push(...(childrenByParent.get(next.id) ?? []));
	}

	descendants.sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
	const items = descendants.map((sub): SessionSubagentItem => {
		const { activity } = sub;
		let state: SubagentVisualState = "done";
		let statusText = activity.lastSummary ?? "Done";
		let statusTone: SessionSubagentItem["statusTone"] = "faint";

		if (activity.pendingPermissionIds.length > 0) {
			state = "permission";
			statusText = activity.pendingPermissionLabel
				? `Needs permission · ${activity.pendingPermissionLabel}`
				: "Needs permission";
			statusTone = "warning";
		} else if (activity.pendingQuestionIds.length > 0) {
			state = "question";
			statusText = activity.pendingQuestionText ?? "Asked a question";
			statusTone = "info";
		} else if (isWorkingChat(sub)) {
			state = "working";
			statusText = activity.currentAction ?? "Working…";
			statusTone = "muted";
		} else if (
			rootWorkingSince !== undefined &&
			sub.createdAt >= rootWorkingSince &&
			hasNeverRun(sub)
		) {
			// A just-spawned subagent is idle until its first turn starts; it is starting, not done.
			state = "working";
			statusText = "Starting…";
			statusTone = "muted";
		} else if (activity.lastError) {
			state = "error";
			statusText = activity.lastError.message;
			statusTone = "destructive";
		}

		return {
			id: sub.id,
			parentChatId: sub.parentId ?? rootChatId,
			name: formatSubagentName(sub.title),
			state,
			statusText,
			statusTone,
			workingSince: activity.workingSince,
			updatedAt: sub.updatedAt,
			paneId: subagentPanesByChatId.get(sub.id),
		};
	});

	return items;
}

function hasNeverRun(chat: ChatSummary): boolean {
	const { activity } = chat;
	return (
		activity.workingSince === undefined &&
		activity.completedAt === undefined &&
		activity.lastSummary === undefined &&
		activity.lastError === undefined
	);
}

function buildAgentItem({
	pane,
	chat,
	chats,
	childrenByParent,
	lastVisitedAt,
	subagentPanesByChatId,
	closed = false,
}: {
	pane?: Pane | undefined;
	chat?: ChatSummary | undefined;
	chats: ChatsById;
	childrenByParent: ReadonlyMap<string, readonly ChatSummary[]>;
	lastVisitedAt: number | undefined;
	subagentPanesByChatId: ReadonlyMap<string, string>;
	closed?: boolean;
}): SessionAgentItem {
	const chatId = chat?.id ?? (pane?.object?.type === "kilo.core/chat" ? pane.object.id : undefined);
	const subagents = chatId
		? collectSubagents(chatId, chats, childrenByParent, subagentPanesByChatId)
		: [];

	const activity = chat?.activity;
	const hasPermission =
		(activity?.pendingPermissionIds.length ?? 0) > 0 ||
		subagents.some((sub) => sub.state === "permission");
	const hasQuestion =
		(activity?.pendingQuestionIds.length ?? 0) > 0 ||
		subagents.some((sub) => sub.state === "question");
	const working =
		(chat !== undefined && isWorkingChat(chat)) ||
		pane?.status === "busy" ||
		subagents.some((sub) => sub.state === "working");
	const hasError = activity?.lastError !== undefined;
	const isUnread =
		pane?.status === "unread" ||
		(activity?.completedAt !== undefined &&
			lastVisitedAt !== undefined &&
			activity.completedAt > lastVisitedAt);

	let state: AgentVisualState = "idle";
	let tileKind: ActivityTileKind = "idle";
	let subtitle: string | null = null;
	let subtitleTone: SessionAgentItem["subtitleTone"] = "faint";

	if (hasPermission) {
		state = "permission";
		tileKind = "permission";
		const detail =
			activity?.pendingPermissionLabel ??
			subagents.find((sub) => sub.state === "permission")?.statusText;
		subtitle = detail
			? detail.startsWith("Needs permission")
				? detail
				: `Needs permission · ${detail}`
			: "Needs permission";
		subtitleTone = "warning";
	} else if (hasQuestion) {
		state = "question";
		tileKind = "question";
		subtitle =
			activity?.pendingQuestionText ??
			subagents.find((sub) => sub.state === "question")?.statusText ??
			"Asked a question";
		subtitleTone = "info";
	} else if (working) {
		state = "working";
		tileKind = "working";
		subtitle = activity?.currentAction ?? "Working…";
		subtitleTone = "muted";
	} else if (hasError) {
		state = "error";
		tileKind = "error";
		subtitle = activity?.lastError?.message ?? "Failed";
		subtitleTone = "destructive";
	} else if (isUnread) {
		state = "unread";
		tileKind = "unread";
		subtitle = activity?.lastSummary ?? "Finished";
		subtitleTone = "muted";
	}

	const rawTitle = chat?.title?.trim() || pane?.title?.trim() || DEFAULT_WORK_SESSION_TITLE;
	const isDone =
		state === "idle" &&
		(activity?.completedAt !== undefined ||
			activity?.lastSummary !== undefined ||
			subagents.length > 0);

	return {
		id: pane?.id ?? chatId ?? rawTitle,
		paneId: pane?.id,
		chatId,
		title: rawTitle,
		tileKind,
		state,
		subtitle,
		subtitleTone,
		workingSince: activity?.workingSince,
		updatedAt: chat?.updatedAt,
		isDone,
		subagents,
		closed,
	};
}

function buildFoldedSummary(
	agents: readonly SessionAgentItem[],
	tabs: readonly SessionTabItem[],
	sessionTitle: string,
): FoldedSummarySegment[] {
	const runningTerminals = tabs.filter((tab) => tab.isRunning && tab.isTerminal);
	const totalSubagents = agents.reduce((sum, agent) => sum + agent.subagents.length, 0);

	if (agents.length === 0) {
		if (runningTerminals.length > 0) {
			const first = runningTerminals[0]!;
			const countLabel =
				runningTerminals.length === 1
					? "1 terminal running"
					: `${runningTerminals.length} terminals running`;
			return [
				{
					text: first.pane.title ? `${countLabel} · ${first.pane.title}` : countLabel,
					tone: "muted",
				},
			];
		}
		if (tabs.length > 0) {
			return [
				{
					text: `${tabs.length} ${tabs.length === 1 ? "tab" : "tabs"} open`,
					tone: "faint",
				},
			];
		}
		return [];
	}

	if (agents.length === 1) {
		const only = agents[0]!;
		if (only.subtitle) {
			const segments: FoldedSummarySegment[] = [
				{
					text: only.subtitle,
					tone:
						only.state === "working"
							? "muted"
							: only.state === "permission"
								? "warning"
								: only.state === "question"
									? "info"
									: only.state === "error"
										? "destructive"
										: only.state === "unread"
											? "muted"
											: "faint",
				},
			];
			if (totalSubagents > 0 && only.state === "working") {
				segments.push({
					text: ` · ${totalSubagents} ${totalSubagents === 1 ? "subagent" : "subagents"}`,
					tone: "faint",
				});
			}
			return segments;
		}
		if (runningTerminals.length > 0) {
			const first = runningTerminals[0]!;
			const countLabel =
				runningTerminals.length === 1
					? "1 terminal running"
					: `${runningTerminals.length} terminals running`;
			return [
				{
					text: first.pane.title ? `${countLabel} · ${first.pane.title}` : countLabel,
					tone: "muted",
				},
			];
		}
		if (totalSubagents > 0 || tabs.length > 0) {
			const parts = ["Ready"];
			if (totalSubagents > 0) {
				parts.push(`${totalSubagents} ${totalSubagents === 1 ? "subagent" : "subagents"}`);
			}
			if (tabs.length > 0) {
				parts.push(`${tabs.length} ${tabs.length === 1 ? "tab" : "tabs"}`);
			}
			return [{ text: parts.join(" · "), tone: "faint" }];
		}
		const trimmedAgentTitle = only.title.trim();
		if (trimmedAgentTitle && trimmedAgentTitle !== sessionTitle.trim()) {
			return [{ text: trimmedAgentTitle, tone: "faint" }];
		}
		return [{ text: "Ready", tone: "faint" }];
	}

	// Multi-agent folded summary
	const waiting = agents.filter(
		(agent) => agent.state === "permission" || agent.state === "question",
	);
	const working = agents.filter((agent) => agent.state === "working");

	if (waiting.length === 1 && working.length === 0) {
		const needy = waiting[0]!;
		const segments: FoldedSummarySegment[] = [
			{
				text:
					needy.subtitle ??
					(needy.state === "permission" ? "Needs permission" : "Asked a question"),
				tone: needy.state === "permission" ? "warning" : "info",
			},
		];
		if (needy.title) {
			segments.push({ text: ` · ${needy.title}`, tone: "faint" });
		}
		return segments;
	}

	if (waiting.length > 0 && working.length > 0) {
		return [
			{
				text: waiting.length === 1 ? "1 needs you" : `${waiting.length} waiting`,
				tone: waiting.every((agent) => agent.state === "question") ? "info" : "warning",
				medium: true,
			},
			{ text: " · ", tone: "muted" },
			{ text: `${working.length} working`, tone: "info" },
		];
	}

	if (waiting.length > 1) {
		return [
			{
				text: `${waiting.length} waiting`,
				tone: waiting.every((agent) => agent.state === "question") ? "info" : "warning",
				medium: true,
			},
		];
	}

	if (working.length > 0) {
		const segments: FoldedSummarySegment[] = [{ text: `${working.length} working`, tone: "info" }];
		if (totalSubagents > 0) {
			segments.push({
				text: ` · ${totalSubagents} ${totalSubagents === 1 ? "subagent" : "subagents"}`,
				tone: "faint",
			});
		}
		return segments;
	}

	if (runningTerminals.length > 0) {
		const first = runningTerminals[0]!;
		const countLabel =
			runningTerminals.length === 1
				? "1 terminal running"
				: `${runningTerminals.length} terminals running`;
		return [
			{
				text: first.pane.title ? `${countLabel} · ${first.pane.title}` : countLabel,
				tone: "muted",
			},
		];
	}

	if (tabs.length > 0) {
		return [
			{
				text: `${agents.length} agents · ${tabs.length} ${tabs.length === 1 ? "tab" : "tabs"}`,
				tone: "faint",
			},
		];
	}

	return [{ text: `${agents.length} agents · Ready`, tone: "faint" }];
}

/** The session's root chats (no parent), most recently updated first. */
function sessionRootChats(
	session: WorkSession,
	chats: ChatsById,
	rootChatsByWorkSession: ReadonlyMap<string, readonly ChatSummary[]>,
): ChatSummary[] {
	const rootIds = new Set(session.chatIds);
	for (const summary of rootChatsByWorkSession.get(session.id) ?? []) {
		rootIds.add(summary.id);
	}
	return [...rootIds]
		.map((id) => chats[id])
		.filter((chat): chat is ChatSummary => chat !== undefined && chat.parentId === null)
		.toSorted((a, b) => b.updatedAt - a.updatedAt);
}

/**
 * Builds the unified session row view model from the work session's open panes
 * and live chats. Pure and deterministic so it can be unit-tested directly.
 */
export function buildSessionRowModel({
	session,
	workSessionPanes,
	chats,
	chatIndex,
	kinds,
	lastVisitedAt,
}: {
	session: WorkSession;
	workSessionPanes: WorkSessionPanes | undefined;
	chats: ChatsById;
	chatIndex?: SessionRowChatIndex | undefined;
	kinds: PaneKinds;
	lastVisitedAt: number | undefined;
}): SessionRowModel {
	const resolvedIndex = chatIndex ?? indexChatsForSessionRows(chats);
	const panes = workSessionPanes?.panes ?? [];

	const subagentPanesByChatId = new Map<string, string>();
	for (const pane of panes) {
		if (pane.kind === "kilo.chat/subagent" && pane.object?.type === "kilo.core/chat") {
			subagentPanesByChatId.set(pane.object.id, pane.id);
		}
	}

	const agentPanes: Pane[] = [];
	const otherPanes: Pane[] = [];
	for (const pane of panes) {
		if (isAgentPane(pane, kinds)) {
			agentPanes.push(pane);
		} else if (pane.kind !== "kilo.chat/subagent") {
			otherPanes.push(pane);
		}
	}

	const agents: SessionAgentItem[] = [];
	const shownChatIds = new Set<string>();
	for (const pane of agentPanes) {
		const chatId = pane.object?.type === "kilo.core/chat" ? pane.object.id : undefined;
		if (chatId) shownChatIds.add(chatId);
		const chat = chatId ? chats[chatId] : undefined;
		agents.push(
			buildAgentItem({
				pane,
				chat,
				chats,
				childrenByParent: resolvedIndex.childrenByParent,
				lastVisitedAt,
				subagentPanesByChatId,
			}),
		);
	}
	// With the session's panes known, its other root chats are closed. Before they are known
	// (Panes not hydrated for the session yet), its chats stand in for the panes, as open.
	const panesKnown = workSessionPanes !== undefined;
	if (panesKnown || agentPanes.length === 0) {
		for (const chat of sessionRootChats(session, chats, resolvedIndex.rootChatsByWorkSession)) {
			if (shownChatIds.has(chat.id)) continue;
			agents.push(
				buildAgentItem({
					chat,
					chats,
					childrenByParent: resolvedIndex.childrenByParent,
					lastVisitedAt,
					subagentPanesByChatId,
					closed: panesKnown,
				}),
			);
		}
	}
	// A closed chat that needs attention or is still working stays in the folded summary.
	const liveAgents = agents.filter((agent) => !agent.closed || agent.state !== "idle");
	const closedAgents = agents.filter((agent) => agent.closed && agent.state === "idle");

	const tabs: SessionTabItem[] = otherPanes
		.map((pane) => {
			const runningSinceRaw = Number(pane.metadata.runningSince);
			return {
				pane,
				isRunning: pane.status === "busy",
				runningSince:
					Number.isFinite(runningSinceRaw) && runningSinceRaw > 0 ? runningSinceRaw : undefined,
				isTerminal: isTerminalPane(pane),
			};
		})
		.toSorted((left, right) => Number(right.isRunning) - Number(left.isRunning));

	const tileAgents = liveAgents.length > 0 ? liveAgents : closedAgents;
	const rawTiles: ActivityTileItem[] = [
		...tileAgents.map((agent) => ({
			key: agentTileKey(agent),
			kind: agent.tileKind,
			closed: agent.closed && agent.state === "idle",
		})),
		...tabs
			.filter((tab) => tab.isRunning && tab.isTerminal)
			.map((tab) => ({ key: tabTileKey(tab.pane), kind: "terminal-running" as const })),
	];

	const activityTiles = rawTiles.toSorted(
		(left, right) => TILE_PRIORITY[left.kind] - TILE_PRIORITY[right.kind],
	);

	const foldedSummary: FoldedSummarySegment[] =
		agents.length === 0 && tabs.length === 0
			? [{ text: "Empty session", tone: "faint" }]
			: liveAgents.length === 0 && tabs.length === 0
				? [
						{
							text: `${closedAgents.length} ${closedAgents.length === 1 ? "agent" : "agents"} · none open`,
							tone: "faint",
						},
					]
				: buildFoldedSummary(liveAgents, tabs, session.title);
	const hasSubagents = agents.some((agent) => agent.subagents.length > 0);
	const hasClosedAgents = agents.some((agent) => agent.closed);

	return {
		agents,
		tabs,
		activityTiles,
		foldedSummary,
		canUnfold: liveAgents.length > 1 || tabs.length > 0 || hasSubagents || hasClosedAgents,
	};
}
