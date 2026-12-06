import { DEFAULT_WORK_SESSION_TITLE as UNTITLED_SESSION_TITLE } from "../../contracts";

import { UNSCOPED_WORKSPACE_FOCUS } from "../../contracts";
import { matchesWorkspaceFocus } from "../shared/workspace-focus";
import {
	needsAttention,
	resolveSessionLocationLabel,
	type SessionActivity,
} from "./session-activity";

export { UNSCOPED_WORKSPACE_FOCUS };

/** Versioned key — bump the suffix if the stored shape changes. */
export const SESSION_LIST_VIEW_STORAGE_KEY = "kilo-ui.session-list-view:v2";
const LEGACY_SESSION_LIST_VIEW_STORAGE_KEY = "kilo-ui.session-list-view:v1";

export const SESSION_LIST_GROUPINGS = ["lifecycle", "workspace", "updated"] as const;
export const SESSION_LIST_ORDERINGS = ["recency", "title"] as const;
export const SESSION_LIST_SHOW_FIELDS = ["workspace", "updated", "pr"] as const;
export const SESSION_LIST_STATUS_FILTERS = [
	"all",
	"attention",
	"working",
	"idle",
	"archived",
] as const;
/** `open` includes drafts; `any` also keeps merged and closed pull requests. */
export const SESSION_LIST_PULL_REQUEST_FILTERS = ["all", "any", "open"] as const;

export type SessionListGrouping = (typeof SESSION_LIST_GROUPINGS)[number];
/** A `kilo.work-sessions/work-session-grouping` contribution, by its key (`<plugin>/<id>`). */
export type ContributedGroupingId = `${string}/${string}`;
export type SessionListGroupingId = SessionListGrouping | ContributedGroupingId;
export type SessionListOrdering = (typeof SESSION_LIST_ORDERINGS)[number];
export type SessionListShowField = (typeof SESSION_LIST_SHOW_FIELDS)[number];
export type SessionListStatusFilter = (typeof SESSION_LIST_STATUS_FILTERS)[number];
export type SessionListPullRequestFilter = (typeof SESSION_LIST_PULL_REQUEST_FILTERS)[number];

export type SessionListView = {
	/** Stays a contributed grouping's id while that grouping is missing, so it returns with its plugin. */
	grouping: SessionListGroupingId;
	ordering: SessionListOrdering;
	show: readonly SessionListShowField[];
	status: SessionListStatusFilter;
	pullRequest: SessionListPullRequestFilter;
	/**
	 * Workspace id to focus, `UNSCOPED_WORKSPACE_FOCUS` for chats without a
	 * workspace, or `null` for all chats.
	 */
	focus: string | null;
};

export const DEFAULT_SESSION_LIST_VIEW: SessionListView = {
	grouping: "lifecycle",
	ordering: "recency",
	show: ["workspace", "updated", "pr"],
	status: "all",
	pullRequest: "all",
	focus: null,
};

/**
 * The pull request state of each session, keyed by session id, from the
 * `kilo.work-sessions/work-session-facet` `pull-request` facet (git).
 */
export type SessionListPullRequests = Readonly<Record<string, { state?: string } | undefined>>;

/** A plugin's grouping and its current categories (`kilo.work-sessions/work-session-grouping`). */
export type SessionListContributedGrouping = {
	id: ContributedGroupingId;
	title: string;
	groups: readonly { id: string; label: string; workSessionIds: readonly string[] }[];
};

export const SESSION_LIST_GROUPING_LABELS: Record<SessionListGrouping, string> = {
	lifecycle: "Status",
	workspace: "Workspace",
	updated: "Updated",
};

export const SESSION_LIST_ORDERING_LABELS: Record<SessionListOrdering, string> = {
	recency: "Updated",
	title: "Title",
};

export const SESSION_LIST_SHOW_LABELS: Record<SessionListShowField, string> = {
	workspace: "Workspace",
	updated: "Updated",
	pr: "PR",
};

export const SESSION_LIST_STATUS_LABELS: Record<SessionListStatusFilter, string> = {
	all: "All",
	attention: "Needs attention",
	working: "Working",
	idle: "Idle",
	archived: "Archived",
};

export const SESSION_LIST_PULL_REQUEST_LABELS: Record<SessionListPullRequestFilter, string> = {
	all: "All",
	any: "Any PR",
	open: "Open PR",
};

export type SessionListViewEntry = {
	/** assistant-ui thread id of the row. */
	id: string;
	/** The work session the row shows; pins are kept per session. Unset until known. */
	sessionId?: string | undefined;
	remoteId?: string | undefined;
	title?: string | undefined;
	sourceIndex: number;
	archived: boolean;
};

export type SessionListSectionTone =
	| "attention"
	| "pinned"
	| "working"
	| "done"
	| "archived"
	| "workspace"
	| "updated"
	| "group";

export type SessionListSectionRow = {
	id: string;
	archived: boolean;
};

export type SessionListSection = {
	key: string;
	label: string | null;
	tone: SessionListSectionTone;
	rows: SessionListSectionRow[];
	workspaceId?: string | undefined;
};

type Lifecycle = Exclude<SessionListStatusFilter, "all">;

type Enriched = SessionListViewEntry & {
	activity: SessionActivity | undefined;
	lifecycle: Lifecycle;
	location: string | null;
	title: string;
};

function isMember<T extends string>(value: unknown, allowed: readonly T[]): value is T {
	return typeof value === "string" && (allowed as readonly string[]).includes(value);
}

export function isContributedGroupingId(value: unknown): value is ContributedGroupingId {
	return typeof value === "string" && /^[^/\s]+\/[^/\s]+$/.test(value);
}

function normalizeShow(value: unknown): SessionListShowField[] {
	if (!Array.isArray(value)) return [...DEFAULT_SESSION_LIST_VIEW.show];
	return SESSION_LIST_SHOW_FIELDS.filter((field) => value.includes(field));
}

export function parseSessionListView(value: unknown): SessionListView {
	if (!value || typeof value !== "object") return DEFAULT_SESSION_LIST_VIEW;
	const record = value as Record<string, unknown>;
	return {
		grouping:
			isMember(record.grouping, SESSION_LIST_GROUPINGS) || isContributedGroupingId(record.grouping)
				? record.grouping
				: DEFAULT_SESSION_LIST_VIEW.grouping,
		ordering: isMember(record.ordering, SESSION_LIST_ORDERINGS)
			? record.ordering
			: DEFAULT_SESSION_LIST_VIEW.ordering,
		show: normalizeShow(record.show),
		status: isMember(record.status, SESSION_LIST_STATUS_FILTERS)
			? record.status
			: DEFAULT_SESSION_LIST_VIEW.status,
		pullRequest: isMember(record.pullRequest, SESSION_LIST_PULL_REQUEST_FILTERS)
			? record.pullRequest
			: DEFAULT_SESSION_LIST_VIEW.pullRequest,
		focus: typeof record.focus === "string" && record.focus.length > 0 ? record.focus : null,
	};
}

export function isDefaultSessionListView(view: SessionListView): boolean {
	const shown = new Set(view.show);
	return (
		view.grouping === DEFAULT_SESSION_LIST_VIEW.grouping &&
		view.ordering === DEFAULT_SESSION_LIST_VIEW.ordering &&
		view.status === DEFAULT_SESSION_LIST_VIEW.status &&
		view.pullRequest === DEFAULT_SESSION_LIST_VIEW.pullRequest &&
		view.show.length === DEFAULT_SESSION_LIST_VIEW.show.length &&
		DEFAULT_SESSION_LIST_VIEW.show.every((field) => shown.has(field)) &&
		view.focus === DEFAULT_SESSION_LIST_VIEW.focus
	);
}

/**
 * The grouping the list shows: status grouping stands in for workspace
 * grouping while a workspace is focused (one workspace makes one group), and
 * for a contributed grouping that isn't there (its plugin is off).
 */
export function resolveSessionListGrouping(
	view: SessionListView,
	contributed: readonly Pick<SessionListContributedGrouping, "id">[] = [],
): SessionListGroupingId {
	if (view.grouping === "workspace" && view.focus) return "lifecycle";
	if (
		isContributedGroupingId(view.grouping) &&
		!contributed.some((grouping) => grouping.id === view.grouping)
	) {
		return "lifecycle";
	}
	return view.grouping;
}

function getLocalStorage(): Storage | null {
	try {
		return globalThis.localStorage ?? null;
	} catch {
		return null;
	}
}

export function readSessionListView(
	storage: Pick<Storage, "getItem"> | null = getLocalStorage(),
): SessionListView {
	if (!storage) return DEFAULT_SESSION_LIST_VIEW;
	try {
		const raw = storage.getItem(SESSION_LIST_VIEW_STORAGE_KEY);
		if (raw) return parseSessionListView(JSON.parse(raw));
		const legacyRaw = storage.getItem(LEGACY_SESSION_LIST_VIEW_STORAGE_KEY);
		if (!legacyRaw) return DEFAULT_SESSION_LIST_VIEW;
		const parsed = parseSessionListView(JSON.parse(legacyRaw));
		// v2 introduced the workspace + updated default show fields; keep all other v1 preferences.
		return { ...parsed, show: [...DEFAULT_SESSION_LIST_VIEW.show] };
	} catch {
		return DEFAULT_SESSION_LIST_VIEW;
	}
}

export function writeSessionListView(
	view: SessionListView,
	storage: Pick<Storage, "setItem"> | null = getLocalStorage(),
): void {
	if (!storage) return;
	try {
		storage.setItem(SESSION_LIST_VIEW_STORAGE_KEY, JSON.stringify(parseSessionListView(view)));
	} catch {
		// Keep the in-memory view usable when persistence is unavailable.
	}
}

/** Versioned key — bump the suffix if the stored shape changes. */
export const SESSION_LIST_ARCHIVED_EXPANDED_STORAGE_KEY =
	"kilo-ui.session-list-archived-expanded:v1";

export function readSessionListArchivedExpanded(
	storage: Pick<Storage, "getItem"> | null = getLocalStorage(),
): boolean {
	if (!storage) return false;
	try {
		return storage.getItem(SESSION_LIST_ARCHIVED_EXPANDED_STORAGE_KEY) === "true";
	} catch {
		return false;
	}
}

export function writeSessionListArchivedExpanded(
	expanded: boolean,
	storage: Pick<Storage, "setItem"> | null = getLocalStorage(),
): void {
	if (!storage) return;
	try {
		storage.setItem(SESSION_LIST_ARCHIVED_EXPANDED_STORAGE_KEY, String(expanded));
	} catch {
		// Keep the in-memory shelf state usable when persistence is unavailable.
	}
}

function isWorking(activity: SessionActivity | undefined): boolean {
	return activity?.status === "busy" || activity?.status === "retry";
}

function lifecycleOf(activity: SessionActivity | undefined, archived: boolean): Lifecycle {
	if (archived) return "archived";
	if (needsAttention(activity)) return "attention";
	if (isWorking(activity)) return "working";
	return "idle";
}

function enrich(
	entries: readonly SessionListViewEntry[],
	activityBySessionId: Readonly<Record<string, SessionActivity>>,
	workspaces: readonly { id: string; name: string }[],
): Enriched[] {
	return entries.map((entry) => {
		const activity = entry.remoteId ? activityBySessionId[entry.remoteId] : undefined;
		return {
			...entry,
			activity,
			lifecycle: lifecycleOf(activity, entry.archived),
			location: resolveSessionLocationLabel(activity, workspaces),
			title: entry.title || UNTITLED_SESSION_TITLE,
		};
	});
}

/**
 * Kilo bumps `updatedAt` after every agent step, so ranking a working session
 * by it makes concurrent runs leapfrog. `workingSince` (the turn start, i.e.
 * the user's last message) holds it still until the turn finishes.
 */
function recencyTime(activity: SessionActivity | undefined): number {
	if (isWorking(activity) && activity?.workingSince !== undefined) return activity.workingSince;
	return activity?.updatedAt ?? activity?.createdAt ?? 0;
}

function sortRows(rows: Enriched[], ordering: SessionListOrdering) {
	return rows.toSorted((left, right) => {
		if (ordering === "title") {
			return left.title.localeCompare(right.title) || left.sourceIndex - right.sourceIndex;
		}
		return (
			recencyTime(right.activity) - recencyTime(left.activity) ||
			left.sourceIndex - right.sourceIndex
		);
	});
}

function toRows(rows: Enriched[]): SessionListSectionRow[] {
	return rows.map(({ id, archived }) => ({ id, archived }));
}

function workspaceKey(row: Enriched): string {
	return row.activity?.workspaceId ?? "unknown";
}

function isPinned(row: SessionListViewEntry, pinnedIds: ReadonlySet<string>): boolean {
	return row.sessionId !== undefined && pinnedIds.has(row.sessionId);
}

function sortAttentionFirst(rows: Enriched[], ordering: SessionListOrdering): Enriched[] {
	const attention = sortRows(
		rows.filter((row) => row.lifecycle === "attention"),
		ordering,
	);
	const rest = sortRows(
		rows.filter((row) => row.lifecycle !== "attention"),
		ordering,
	);
	return [...attention, ...rest];
}

function startOfLocalDay(ms: number): number {
	const date = new Date(ms);
	date.setHours(0, 0, 0, 0);
	return date.getTime();
}

function recencyBucket(
	stamp: number | undefined,
	now: number,
): { key: string; label: string; order: number } {
	if (stamp === undefined) return { key: "older", label: "Older", order: 4 };
	const days = Math.round((startOfLocalDay(now) - startOfLocalDay(stamp)) / 86_400_000);
	if (days <= 0) return { key: "today", label: "Today", order: 0 };
	if (days === 1) return { key: "yesterday", label: "Yesterday", order: 1 };
	if (days < 7) return { key: "week", label: "Last 7 Days", order: 2 };
	if (days < 30) return { key: "month", label: "Last 30 Days", order: 3 };
	return { key: "older", label: "Older", order: 4 };
}

/**
 * Every known workspace gets a group, even with no chats, so a new workspace
 * is visible before its first chat and stays visible after its last one is
 * archived or deleted. Chats from deleted or no workspace still add groups;
 * the "No workspace" group always comes last.
 */
function workspaceSections(
	rows: Enriched[],
	workspaces: readonly { id: string; name: string }[],
	ordering: SessionListOrdering,
): SessionListSection[] {
	const groups = new Map<string, { label: string; rows: Enriched[] }>(
		workspaces.map((workspace) => [workspace.id, { label: workspace.name, rows: [] }]),
	);
	for (const row of rows) {
		const key = workspaceKey(row);
		const group = groups.get(key);
		if (group) {
			group.rows.push(row);
			continue;
		}
		groups.set(key, { label: row.location ?? "No workspace", rows: [row] });
	}

	const hasAttention = (groupRows: readonly Enriched[]) =>
		groupRows.some((row) => row.lifecycle === "attention");

	return [...groups.entries()]
		.toSorted(
			(left, right) =>
				Number(left[0] === "unknown") - Number(right[0] === "unknown") ||
				Number(!hasAttention(left[1].rows)) - Number(!hasAttention(right[1].rows)) ||
				left[1].label.localeCompare(right[1].label) ||
				left[0].localeCompare(right[0]),
		)
		.map(([key, group]) => ({
			key: `workspace:${key}`,
			label: group.label,
			tone: "workspace" as const,
			rows: toRows(sortAttentionFirst(group.rows, ordering)),
			...(key === "unknown" ? {} : { workspaceId: key }),
		}));
}

function updatedSections(
	rows: Enriched[],
	ordering: SessionListOrdering,
	now: number,
): SessionListSection[] {
	const groups = new Map<string, { label: string; order: number; rows: Enriched[] }>();
	for (const row of rows) {
		const bucket = recencyBucket(row.activity?.updatedAt ?? row.activity?.createdAt, now);
		const group = groups.get(bucket.key);
		if (group) {
			group.rows.push(row);
			continue;
		}
		groups.set(bucket.key, { label: bucket.label, order: bucket.order, rows: [row] });
	}

	return [...groups.entries()]
		.toSorted((left, right) => left[1].order - right[1].order)
		.map(([key, group]) => ({
			key: `updated:${key}`,
			label: group.label,
			tone: "updated" as const,
			rows: toRows(sortAttentionFirst(group.rows, ordering)),
		}));
}

/**
 * A shelf per category, rows in the category's own order; the list's ordering
 * doesn't apply, so the list matches the grouping's own view (a board's
 * columns). Empty categories keep their shelf, as that view keeps them.
 */
function contributedSections(
	rows: Enriched[],
	grouping: SessionListContributedGrouping,
): SessionListSection[] {
	const rowsBySessionId = new Map(
		rows.flatMap((row) => (row.sessionId === undefined ? [] : [[row.sessionId, row] as const])),
	);
	const shown = new Set<string>();
	return grouping.groups.map((group) => {
		const groupRows = group.workSessionIds.flatMap((workSessionId) => {
			const row = rowsBySessionId.get(workSessionId);
			if (!row || shown.has(workSessionId)) return [];
			shown.add(workSessionId);
			return [row];
		});
		return {
			key: `group:${group.id}`,
			label: group.label,
			tone: "group" as const,
			rows: toRows(groupRows),
		};
	});
}

function contributedSessionIds(grouping: SessionListContributedGrouping): ReadonlySet<string> {
	return new Set(grouping.groups.flatMap((group) => group.workSessionIds));
}

/** Matches the row's PR badge: sessions sharing a checkout share its pull request. */
function matchesPullRequestFilter(
	sessionId: string | undefined,
	filter: SessionListPullRequestFilter,
	pullRequests: SessionListPullRequests,
): boolean {
	if (filter === "all") return true;
	const pullRequest = sessionId ? pullRequests[sessionId] : undefined;
	if (!pullRequest) return false;
	return filter === "any" || pullRequest.state === "open";
}

/**
 * Groups filtered session-list entries for the sidebar. Status grouping
 * partitions attention into its own first section. Workspace and updated
 * grouping keep those sessions in their folder/day, sorted to the top.
 * Pinned active sessions are a separate first section in every built-in
 * mode, while archived sessions always occupy the final shelf. A contributed
 * grouping shows only the sessions in its categories, pinned ones included
 * in theirs.
 */
export function buildSessionListSections(args: {
	entries: readonly SessionListViewEntry[];
	activityBySessionId: Readonly<Record<string, SessionActivity>>;
	workspaces: readonly { id: string; name: string }[];
	view: SessionListView;
	pinnedIds?: ReadonlySet<string>;
	/** `null`/absent when pull request status is unavailable; the filter is then ignored. */
	pullRequestBySessionId?: SessionListPullRequests | null;
	/** Plugins' groupings; the view may choose one by id. */
	groupings?: readonly SessionListContributedGrouping[];
	now?: number;
}): SessionListSection[] {
	const groupings = args.groupings ?? [];
	const groupingId = resolveSessionListGrouping(args.view, groupings);
	const contributed = groupings.find((grouping) => grouping.id === groupingId);
	const inContributed = contributed ? contributedSessionIds(contributed) : null;
	const pinnedIds = contributed ? new Set<string>() : (args.pinnedIds ?? new Set<string>());
	const pullRequests = args.pullRequestBySessionId;
	const rows = enrich(args.entries, args.activityBySessionId, args.workspaces).filter((row) => {
		if (inContributed && !(row.sessionId !== undefined && inContributed.has(row.sessionId))) {
			return false;
		}
		if (args.view.status !== "all" && row.lifecycle !== args.view.status) return false;
		if (!matchesWorkspaceFocus(row.activity?.workspaceId, args.view.focus)) return false;
		if (
			pullRequests &&
			!matchesPullRequestFilter(row.remoteId, args.view.pullRequest, pullRequests)
		)
			return false;
		return true;
	});

	const pullAttention = groupingId === "lifecycle";
	const attention = pullAttention
		? sortRows(
				rows.filter((row) => row.lifecycle === "attention"),
				args.view.ordering,
			)
		: [];
	const rest = pullAttention ? rows.filter((row) => row.lifecycle !== "attention") : rows;
	const archived = sortRows(
		rest.filter((row) => row.lifecycle === "archived"),
		args.view.ordering,
	);
	const activeRows = rest.filter((row) => row.lifecycle !== "archived");
	const pinned = sortRows(
		activeRows.filter((row) => isPinned(row, pinnedIds)),
		args.view.ordering,
	);
	const unpinned = activeRows.filter((row) => !isPinned(row, pinnedIds));

	const sections: SessionListSection[] = [];
	if (attention.length > 0) {
		sections.push({
			key: "attention",
			label: "Needs attention",
			tone: "attention",
			rows: toRows(attention),
		});
	}
	if (pinned.length > 0) {
		sections.push({
			key: "pinned",
			label: "Pinned",
			tone: "pinned",
			rows: toRows(pinned),
		});
	}

	if (contributed) {
		// Archived sessions only ever land in the Archived shelf, so under that
		// filter every category would be empty.
		if (args.view.status !== "archived") {
			sections.push(...contributedSections(unpinned, contributed));
		}
	} else if (!isContributedGroupingId(groupingId)) {
		pushBuiltInSections(sections, groupingId, unpinned, args);
	}
	if (archived.length > 0) {
		sections.push({ key: "archived", label: "Archived", tone: "archived", rows: toRows(archived) });
	}
	return sections;
}

function pushBuiltInSections(
	sections: SessionListSection[],
	grouping: SessionListGrouping,
	unpinned: Enriched[],
	args: {
		workspaces: readonly { id: string; name: string }[];
		view: SessionListView;
		now?: number;
	},
): void {
	switch (grouping) {
		case "lifecycle": {
			const working = sortRows(
				unpinned.filter((row) => row.lifecycle === "working"),
				args.view.ordering,
			);
			const done = sortRows(
				unpinned.filter((row) => row.lifecycle !== "working"),
				args.view.ordering,
			);
			if (working.length > 0) {
				sections.push({ key: "working", label: "Working", tone: "working", rows: toRows(working) });
			}
			if (done.length > 0) {
				sections.push({ key: "done", label: "Done", tone: "done", rows: toRows(done) });
			}
			break;
		}
		case "workspace": {
			// Archived chats only ever land in the Archived shelf, so under that
			// filter every workspace group would be empty.
			const workspaces = args.view.status === "archived" ? [] : args.workspaces;
			sections.push(...workspaceSections(unpinned, workspaces, args.view.ordering));
			break;
		}
		case "updated": {
			sections.push(...updatedSections(unpinned, args.view.ordering, args.now ?? Date.now()));
			break;
		}
		default: {
			const _exhaustive: never = grouping;
			return _exhaustive;
		}
	}
}

export function visibleShowFields(view: SessionListView): SessionListShowField[] {
	const workspaceStated = view.focus !== null || view.grouping === "workspace";
	return view.show.filter((field) => !(field === "workspace" && workspaceStated));
}

/** The workspace a new chat should start in while this focus is shown. */
export function workspaceIdForFocus(focus: string | null): string | null {
	return focus === UNSCOPED_WORKSPACE_FOCUS ? null : focus;
}
