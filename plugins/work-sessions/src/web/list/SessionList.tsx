import { useVirtualizer } from "@tanstack/react-virtual";
import {
	ChevronDownIcon,
	EllipsisIcon,
	FolderIcon,
	MessageSquareIcon,
	PencilIcon,
	PinIcon,
	PlusIcon,
	SearchIcon,
	SquarePenIcon,
	Trash2Icon,
} from "lucide-react";
import {
	createContext,
	use,
	useEffect,
	useLayoutEffect,
	useImperativeHandle,
	useRef,
	useState,
	type FC,
	type KeyboardEvent,
	type MouseEvent,
	type ReactNode,
	type Ref,
	type RefObject,
} from "react";

import { KernelWindows, type DomainObjectHandle } from "@kilo-desktop/kernel";
import {
	RenderContribution,
	useDomainObject,
	useDomainObjectState,
	useExtensions,
} from "@kilo-desktop/kernel/web";
import { Button } from "@kilo-desktop/ui/components/button";
import {
	createHoverCardHandle,
	type HoverCardActions,
	type HoverCardHandle,
} from "@kilo-desktop/ui/components/hover-card";
import { Kbd } from "@kilo-desktop/ui/components/kbd";
import {
	Command,
	CommandDialog,
	CommandEmpty,
	CommandGroup,
	CommandInput,
	CommandItem,
	CommandList,
	CommandSeparator,
} from "@kilo-desktop/ui/components/command";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@kilo-desktop/ui/components/dropdown-menu";
import {
	SidebarMenu,
	SidebarMenuButton,
	SidebarMenuItem,
} from "@kilo-desktop/ui/components/sidebar";
import { ToggleGroup, ToggleGroupItem } from "@kilo-desktop/ui/components/toggle-group";
import {
	Tooltip,
	TooltipContent,
	TooltipProvider,
	TooltipTrigger,
} from "@kilo-desktop/ui/components/tooltip";
import {
	useWorkspacePickerSource,
	workspaceGlyphColor,
} from "@kilo-desktop/ui/components/workspace-picker";
import { cn } from "@kilo-desktop/ui/lib/utils";

import {
	Panes,
	paneWindows,
	UNSCOPED_WORKSPACE_FOCUS,
	WorkSessionListAction,
	WorkSessions,
	WorkSessionsWindow,
	Workspaces,
	type PanesState,
	type Workspace,
	type WorkSession,
	type WorkSessionsWindowState,
} from "../../contracts";
import { lastVisitedOf, useLastVisits, type LastVisited } from "../attention/last-visited";
import { useChats, useSessionActivities } from "../attention/live-activity";
import type { ChatsById } from "../attention/session-chats";
import { startNewWorkSession } from "../home/new-session";
import { directoryBasename } from "../shared/directory";
import {
	useWorkSessionSearchOpen,
	visibleWorkSessions,
	workSessionSearch,
} from "../shared/list-state";
import { usePaneKinds, type PaneKinds } from "../shared/pane-kinds";
import { useShortcutHints } from "../shared/shortcut-hints";
import { resolveWorkspaceFocus } from "../shared/workspace-focus";
import { WorkspaceSourceProvider } from "../shared/workspace-source";
import {
	activityOfSession,
	deriveSessionRowState,
	resolveSessionLocationLabel,
	sessionRowCapabilities,
	type SessionActivity,
} from "./session-activity";
import {
	buildSessionListSections,
	readSessionListArchivedExpanded,
	resolveSessionListGrouping,
	SESSION_LIST_STATUS_LABELS,
	visibleShowFields,
	workspaceIdForFocus,
	writeSessionListArchivedExpanded,
	type SessionListContributedGrouping,
	type SessionListSection,
	type SessionListSectionRow,
	type SessionListShowField,
	type SessionListView,
} from "./session-list-view";
import { SessionBulkDeleteDialog, SessionBulkMenuItems } from "./session-bulk-actions";
import {
	EMPTY_SESSION_LIST_SELECTION,
	extendSessionListSelection,
	selectSessionListRange,
} from "./session-list-selection";
import {
	beginSectionMotion,
	playReorder,
	playViewChange,
	revealSection,
} from "./session-list-motion";
import { SessionListViewMenu } from "./session-list-view-menu";
import { MoreActionsTrigger } from "./session-row-actions";
import { SessionRelativeTime } from "./session-row-display";
import { SessionListHoverCard, type SessionRowHoverPayload } from "./session-row-hover-card";
import { SessionRow } from "./SessionRow";
import { indexChatsForSessionRows, type SessionRowChatIndex } from "./session-row-model";
import { WorkspaceFolderPill } from "./session-row-tiles";
import { usePrefetchWorkSession } from "./use-prefetch-work-session";
import { useContributedGroupings } from "./use-contributed-groupings";
import { usePullRequestFacet } from "./use-pull-request-facet";
import { useSessionListView } from "./use-session-list-view";
import { WorkspaceFilter } from "./WorkspaceFilter";

/*
 * The session list (kilo.shell/left-sidebar): the New session and Search
 * entries, the workspace filter and view menu, then sessions grouped into
 * shelves — pinned, by status, workspace or day, and archived last. Rows are
 * virtualised; work sessions come from `work-sessions`, the window's focus and open
 * work session from `window`.
 */

/** Override Button/Input `rounded-lg` so radius matches sidebar menu items. */
const sidebarNavRadiusClassName = "rounded-md!";

const workspaceHeaderActionsClassName =
	"pointer-events-none absolute top-1/2 right-1 flex -translate-y-1/2 items-center gap-0.5 opacity-0 transition-opacity group-hover/workspace-row:pointer-events-auto group-hover/workspace-row:opacity-100 group-focus-within/workspace-row:pointer-events-auto group-focus-within/workspace-row:opacity-100 group-has-[[data-popup-open]]/workspace-row:pointer-events-auto group-has-[[data-popup-open]]/workspace-row:opacity-100";

const SESSION_LIST_OVERSCAN = 10;
const SESSION_ROW_FOLDED_PX = 64;
const SESSION_ROW_UNFOLDED_PX = 180;
const SESSION_ROW_ARCHIVED_PX = 28;
const SESSION_SHELF_HEADER_PX = 32;
const SESSION_EMPTY_NOTE_PX = 24;
// `mt-1` before each section: keeps section headers tight against the preceding row or header.
const SESSION_SECTION_GAP_PX = 4;
const DEFAULT_EXPANDED_SECTIONS: Readonly<Record<string, boolean>> = { archived: false };
const NO_SESSIONS: readonly WorkSession[] = [];
const NO_WORKSPACES: readonly Workspace[] = [];
const NO_PANES: PanesState["byWorkSession"] = {};
const EMPTY_NAVIGATOR: WorkSessionsWindowState = {
	focus: null,
	activeWorkSessionId: null,
	view: null,
	detachedViews: [],
};

const selectWorkSessions = (state: { workSessions: readonly WorkSession[] }) => state.workSessions;
const selectWorkspaces = (state: { workspaces: readonly Workspace[] }) => state.workspaces;
const selectNavigator = (state: WorkSessionsWindowState) => state;
const selectPanesByWorkSession = (state: PanesState) => state.byWorkSession;

type SessionsHandle = DomainObjectHandle<typeof WorkSessions>;

interface SessionListChrome {
	readonly show: readonly SessionListShowField[];
	readonly singleWorkspaceFocus: boolean;
	readonly activeWorkSessionId: string | null;
	readonly workspaces: readonly Workspace[];
	readonly sessions: SessionsHandle | null;
	readonly open: (sessionId: string) => void;
	readonly openPane: (sessionId: string, paneId: string) => void;
	/** The pointer came to rest on a session's row: load it ahead (`usePrefetchWorkSession`). */
	readonly intendToOpen: (sessionId: string) => void;
	readonly cancelIntentToOpen: () => void;
	readonly activities: Readonly<Record<string, SessionActivity>>;
	readonly visits: LastVisited;
	readonly chats: ChatsById;
	readonly chatIndex: SessionRowChatIndex;
	readonly panesByWorkSession: PanesState["byWorkSession"];
	readonly kinds: PaneKinds;
	readonly unfoldedSessionIds: ReadonlySet<string>;
	readonly toggleUnfold: (sessionId: string) => void;
	/** Session id → number chip while the go-to-session modifier is held. */
	readonly shortcutHints: ReadonlyMap<string, string>;
	/** ⌘/⇧-click multi-selection, by session id. */
	readonly selectedIds: ReadonlySet<string>;
	readonly selectRow: (id: string, range: boolean) => void;
	readonly clearSelection: () => void;
	/** Opens the delete confirm for the selection. */
	readonly deleteSelection: () => void;
	readonly hoverCardHandle: HoverCardHandle<SessionRowHoverPayload>;
}

const DEFAULT_HOVER_CARD_HANDLE = createHoverCardHandle<SessionRowHoverPayload>();

const EMPTY_PANE_KINDS: PaneKinds = {
	byKey: new Map(),
	inSession: [],
	newSession: [],
	layoutKindOf: () => "tool",
};

const SessionListChromeContext = createContext<SessionListChrome>({
	show: [],
	singleWorkspaceFocus: false,
	activeWorkSessionId: null,
	workspaces: [],
	sessions: null,
	open: () => undefined,
	openPane: () => undefined,
	intendToOpen: () => undefined,
	cancelIntentToOpen: () => undefined,
	activities: {},
	visits: { sessions: {}, originChats: {} },
	chats: {},
	chatIndex: { childrenByParent: new Map(), rootChatsByWorkSession: new Map() },
	panesByWorkSession: NO_PANES,
	kinds: EMPTY_PANE_KINDS,
	unfoldedSessionIds: new Set(),
	toggleUnfold: () => undefined,
	shortcutHints: new Map(),
	selectedIds: new Set(),
	selectRow: () => undefined,
	clearSelection: () => undefined,
	deleteSelection: () => undefined,
	hoverCardHandle: DEFAULT_HOVER_CARD_HANDLE,
});

type VirtualSessionListEntry =
	| {
			kind: "header";
			key: string;
			sectionKey: string;
			tone: SessionListSection["tone"];
			label: string;
			count: number;
			workspaceId: string | undefined;
			expanded: boolean;
			spaceBefore: boolean;
	  }
	| {
			kind: "row";
			key: string;
			sectionKey: string;
			row: SessionListSectionRow;
			workspaceIndented: boolean;
			archivedSection: boolean;
			/** Directly under a section heading. */
			firstInSection: boolean;
			spaceBefore: boolean;
	  }
	| {
			kind: "empty-section";
			key: string;
			sectionKey: string;
			qaId: string;
			label: string;
			spaceBefore: boolean;
	  };

/** Why a filtered list is empty, or null when no filter is active. */
function filteredEmptyLabel(view: Pick<SessionListView, "status" | "pullRequest">): string | null {
	const byStatus = view.status !== "all";
	const byPullRequest = view.pullRequest !== "all";
	if (byStatus && byPullRequest) return "No matching sessions";
	if (byStatus) return `No sessions matching "${SESSION_LIST_STATUS_LABELS[view.status]}"`;
	if (view.pullRequest === "open") return "No sessions with open pull requests";
	if (byPullRequest) return "No sessions with pull requests";
	return null;
}

/** The note under an empty workspace group or category. */
function emptySectionLabel(view: Pick<SessionListView, "status" | "pullRequest">): string {
	return filteredEmptyLabel(view) ?? "No sessions yet";
}

/** Why the whole list is empty, or null when there is nothing to explain. */
function sessionListEmptyLabel(
	view: Pick<SessionListView, "focus" | "status" | "pullRequest">,
	workspaces: readonly { id: string; name: string }[],
	grouping: SessionListContributedGrouping | undefined,
): string | null {
	if (view.focus === UNSCOPED_WORKSPACE_FOCUS) return "No sessions outside a workspace";
	const focusedWorkspace = workspaces.find((workspace) => workspace.id === view.focus);
	if (focusedWorkspace) return `No sessions in ${focusedWorkspace.name}`;
	return filteredEmptyLabel(view) ?? (grouping ? `No sessions in ${grouping.title}` : null);
}

/**
 * The Archived filter opens the Archived shelf, since it holds every match.
 * Leaving the filter restores the persisted preference, which the filter
 * itself never overwrites.
 */
function archivedShelfExpandedFor(status: SessionListView["status"]): boolean {
	return status === "archived" || readSessionListArchivedExpanded();
}

/** Workspace groups and categories stay when empty, with a note; other shelves go. */
function emptySectionQaId(section: SessionListSection): string | null {
	if (section.workspaceId) return `session-list-workspace-empty-${section.workspaceId}`;
	if (section.tone === "group")
		return `session-list-group-empty-${section.key.slice("group:".length)}`;
	return null;
}

function flattenSessionListSections(
	sections: readonly SessionListSection[],
	expanded: Readonly<Record<string, boolean>>,
	options: { spaceBeforeFirst: boolean; emptySectionLabel: string },
): VirtualSessionListEntry[] {
	const entries: VirtualSessionListEntry[] = [];
	let firstEntry = true;
	let hasHeader = false;

	for (const section of sections) {
		const isExpanded = !section.label || expanded[section.key] !== false;
		if (section.label) {
			entries.push({
				kind: "header",
				key: `header:${section.key}`,
				sectionKey: section.key,
				tone: section.tone,
				label: section.label,
				count: section.rows.length,
				workspaceId: section.workspaceId,
				expanded: isExpanded,
				spaceBefore: (firstEntry && options.spaceBeforeFirst) || hasHeader,
			});
			firstEntry = false;
			hasHeader = true;
		}

		if (!isExpanded) continue;
		const qaId = emptySectionQaId(section);
		if (qaId && section.rows.length === 0) {
			entries.push({
				kind: "empty-section",
				key: `empty:${section.key}`,
				sectionKey: section.key,
				qaId,
				label: options.emptySectionLabel,
				spaceBefore: false,
			});
		}
		for (const [index, row] of section.rows.entries()) {
			entries.push({
				kind: "row",
				key: `row:${row.id}`,
				sectionKey: section.key,
				row,
				workspaceIndented: section.tone === "workspace",
				archivedSection: section.tone === "archived",
				firstInSection: index === 0 && Boolean(section.label),
				spaceBefore: firstEntry && options.spaceBeforeFirst,
			});
			firstEntry = false;
		}
	}

	return entries;
}

interface SessionListShape {
	readonly sections: readonly SessionListSection[];
	readonly pinnedSections: readonly SessionListSection[];
	readonly groupedSections: readonly SessionListSection[];
	/** Keys of the shelves with a header, which can be collapsed. */
	readonly collapsibleKeys: readonly string[];
}

/** The list's shelves for the view, split into the pinned shelf and the rest. */
function shapeSessionList(input: {
	readonly sessions: readonly WorkSession[];
	readonly activities: Readonly<Record<string, SessionActivity>>;
	readonly workspaces: readonly Workspace[];
	readonly view: SessionListView;
	readonly pullRequests: ReturnType<typeof usePullRequestFacet>;
	readonly groupings: readonly SessionListContributedGrouping[];
}): SessionListShape {
	const { sessions } = input;
	const sections = buildSessionListSections({
		entries: sessions.map((session, sourceIndex) => ({
			id: session.id,
			sessionId: session.id,
			remoteId: session.id,
			title: session.title,
			sourceIndex,
			archived: session.archived,
		})),
		activityBySessionId: input.activities,
		workspaces: input.workspaces,
		view: input.view,
		pinnedIds: new Set(sessions.filter((session) => session.pinned).map((session) => session.id)),
		pullRequestBySessionId: input.pullRequests,
		groupings: input.groupings,
	});
	return {
		sections,
		pinnedSections: sections.filter((section) => section.tone === "pinned"),
		groupedSections: sections.filter((section) => section.tone !== "pinned"),
		collapsibleKeys: sections.flatMap((section) => (section.label ? [section.key] : [])),
	};
}

/** The sessions' live activities and the list's shelves for `view`. */
function useSessionListShape(
	sessions: readonly WorkSession[],
	workspaces: readonly Workspace[],
	view: SessionListView,
	pullRequests: ReturnType<typeof usePullRequestFacet>,
	groupings: readonly SessionListContributedGrouping[],
) {
	const activities = useSessionActivities(sessions);
	const shape = shapeSessionList({
		sessions,
		activities,
		workspaces,
		view,
		pullRequests,
		groupings,
	});
	return { activities, shape };
}

/** The virtualised entries for the expanded shelves, with the session rows' ids in list order. */
function flattenSessionList(
	shape: SessionListShape,
	expanded: Readonly<Record<string, boolean>>,
	view: SessionListView,
): {
	readonly entries: readonly VirtualSessionListEntry[];
	readonly rowOrder: readonly string[];
	/** Rows that are not archived: the ones go-to-session shortcuts number. */
	readonly visibleSessionIds: readonly string[];
} {
	const label = emptySectionLabel(view);
	const entries = [
		...flattenSessionListSections(shape.pinnedSections, expanded, {
			spaceBeforeFirst: false,
			emptySectionLabel: label,
		}),
		...flattenSessionListSections(shape.groupedSections, expanded, {
			spaceBeforeFirst: shape.pinnedSections.length > 0,
			emptySectionLabel: label,
		}),
	];
	return {
		entries,
		rowOrder: entries.flatMap((entry) => (entry.kind === "row" ? [entry.row.id] : [])),
		visibleSessionIds: entries.flatMap((entry) =>
			entry.kind === "row" && !entry.row.archived ? [entry.row.id] : [],
		),
	};
}

/** The selected ids still in `rowOrder`, in list order. */
function selectedRowIds(
	rowOrder: readonly string[],
	selection: { readonly ids: ReadonlySet<string> },
): ReadonlySet<string> {
	return new Set(rowOrder.filter((id) => selection.ids.has(id)));
}

/**
 * The list's rows for the expanded shelves; publishes the visible sessions
 * (`visibleWorkSessions`) and returns their go-to-session shortcut hints.
 */
function useSessionListRows(
	shape: SessionListShape,
	expanded: Readonly<Record<string, boolean>>,
	view: SessionListView,
) {
	const { entries, rowOrder, visibleSessionIds } = flattenSessionList(shape, expanded, view);
	useEffect(() => visibleWorkSessions.set(visibleSessionIds), [visibleSessionIds]);
	const shortcutHints = useShortcutHints("work-session", visibleSessionIds);
	return { entries, rowOrder, shortcutHints };
}

/** kilo.work-sessions' contribution to kilo.shell/left-sidebar. */
export function SessionList() {
	return (
		<WorkspaceSourceProvider>
			<SessionListContent />
		</WorkspaceSourceProvider>
	);
}

function SessionListContent() {
	const { view: storedView, update, reset } = useSessionListView();
	const sessionsHandle = useDomainObject(WorkSessions);
	const sessions = useDomainObjectState(WorkSessions, selectWorkSessions) ?? NO_SESSIONS;
	const workspaceSource = useWorkspacePickerSource();
	const workspaces = useDomainObjectState(Workspaces, selectWorkspaces) ?? NO_WORKSPACES;
	const navigatorHandle = useDomainObject(WorkSessionsWindow);
	const navigator = useDomainObjectState(WorkSessionsWindow, selectNavigator) ?? EMPTY_NAVIGATOR;
	const panesHandle = useDomainObject(Panes);
	const panesByWorkSession = useDomainObjectState(Panes, selectPanesByWorkSession) ?? NO_PANES;
	const windowsHandle = useDomainObject(KernelWindows);
	const chats = useChats();
	const chatIndex = indexChatsForSessionRows(chats);
	const kinds = usePaneKinds();
	const [unfoldedSessionIds, setUnfoldedSessionIds] = useState<ReadonlySet<string>>(
		() => new Set(),
	);

	const view = { ...storedView, focus: navigator.focus };
	const setFocus = (focus: string | null) => {
		void navigatorHandle?.methods.setFocus({ focus });
		workspaceSource.setActiveWorkspaceId(workspaceIdForFocus(focus));
	};
	const updateView = (patch: Partial<SessionListView>) => {
		const { focus, ...rest } = patch;
		if (focus !== undefined) setFocus(focus);
		if (Object.keys(rest).length > 0) update(rest);
	};
	const open = (workSessionId: string) =>
		void navigatorHandle?.methods.openWorkSession({ workSessionId });
	const openPane = (workSessionId: string, paneId: string) => {
		const popped = windowsHandle
			? paneWindows(windowsHandle.getState()).find(
					(win) => win.workSessionId === workSessionId && win.paneId === paneId,
				)
			: undefined;
		if (popped && windowsHandle) {
			void windowsHandle.methods.focus({ windowId: popped.windowId });
			return;
		}
		open(workSessionId);
		void panesHandle?.methods.activate({ workSessionId, paneId });
	};
	const [hoverCardHandle] = useState(() => createHoverCardHandle<SessionRowHoverPayload>());
	const hoverCardActionsRef = useRef<HoverCardActions>(null);
	const toggleUnfold = (sessionId: string) => {
		hoverCardActionsRef.current?.close();
		setUnfoldedSessionIds((current) => {
			const next = new Set(current);
			if (next.has(sessionId)) next.delete(sessionId);
			else next.add(sessionId);
			return next;
		});
	};
	const prefetch = usePrefetchWorkSession();

	const [expanded, setExpanded] = useState<Record<string, boolean>>(() => ({
		...DEFAULT_EXPANDED_SECTIONS,
		archived: archivedShelfExpandedFor(view.status),
	}));
	const [statusFilter, setStatusFilter] = useState(view.status);
	if (statusFilter !== view.status) {
		setStatusFilter(view.status);
		setExpanded((current) => ({ ...current, archived: archivedShelfExpandedFor(view.status) }));
	}
	const focus = resolveWorkspaceFocus(view.focus, workspaces);
	const pullRequests = usePullRequestFacet();
	const groupings = useContributedGroupings();
	const groupingId = resolveSessionListGrouping(view, groupings);
	const contributedGrouping = groupings.find((grouping) => grouping.id === groupingId);
	const pullRequestFilterAvailable = pullRequests !== null;
	const pullRequest = pullRequestFilterAvailable ? view.pullRequest : "all";
	const resolvedView =
		focus === view.focus && pullRequest === view.pullRequest
			? view
			: { ...view, focus, pullRequest };
	const show = visibleShowFields(resolvedView);
	const { activities, shape } = useSessionListShape(
		sessions,
		workspaces,
		resolvedView,
		pullRequests,
		groupings,
	);
	const visits = useLastVisits();
	const listRef = useRef<HTMLDivElement>(null);
	// The section a toggle just opened; its rows fade in once they are rendered.
	const pendingReveal = useRef<string | null>(null);
	useLayoutEffect(() => {
		const sectionKey = pendingReveal.current;
		if (!sectionKey) return;
		pendingReveal.current = null;
		revealSection(listRef.current, sectionKey);
	});
	const viewportRef = useRef<SessionListViewportHandle>(null);
	const [selection, setSelection] = useState(EMPTY_SESSION_LIST_SELECTION);
	const [deleting, setDeleting] = useState<readonly WorkSession[] | null>(null);
	// Scroll back to the top whenever the list shows a different scope.
	const listScope = JSON.stringify([
		resolvedView.focus,
		resolvedView.grouping,
		resolvedView.ordering,
		resolvedView.status,
		resolvedView.pullRequest,
	]);
	const scrolledScopeRef = useRef<string | null>(null);
	useEffect(() => {
		if (scrolledScopeRef.current === listScope) return;
		scrolledScopeRef.current = listScope;
		listRef.current?.scrollTo({ top: 0 });
	}, [listScope]);

	const { sections, collapsibleKeys } = shape;
	const {
		entries: virtualEntries,
		rowOrder,
		shortcutHints,
	} = useSessionListRows(shape, expanded, resolvedView);
	const allCollapsed =
		collapsibleKeys.length > 0 && collapsibleKeys.every((key) => expanded[key] === false);
	const emptyLabel = sessionListEmptyLabel(resolvedView, workspaces, contributedGrouping);
	const newSessionInWorkspace = (workspaceId: string) => {
		workspaceSource.setActiveWorkspaceId(workspaceId);
		void navigatorHandle?.methods.closeWorkSession(undefined);
	};

	const sessionsById = new Map(sessions.map((session) => [session.id, session]));

	// Rows that leave the list (deleted, filtered, collapsed) drop out of the selection.
	const selectedIds = selectedRowIds(rowOrder, selection);
	const openId = navigator.view ? null : navigator.activeWorkSessionId;
	const selectRow = (id: string, range: boolean) =>
		setSelection((current) =>
			extendSessionListSelection(current, { id, range, order: rowOrder, openId }),
		);
	const clearSelection = () => setSelection(EMPTY_SESSION_LIST_SELECTION);
	const focusRow = (id: string) => {
		const focus = () => {
			const trigger = listRef.current?.querySelector<HTMLElement>(
				`[data-session-id="${CSS.escape(id)}"] [data-qa-id="session-list-item-trigger"]`,
			);
			trigger?.focus();
			return trigger;
		};
		viewportRef.current?.scrollToIndex(
			virtualEntries.findIndex((entry) => entry.key === `row:${id}`),
		);
		// A row scrolled in from outside the window mounts on the next frame.
		if (!focus()) requestAnimationFrame(focus);
	};
	/** ↑/↓ move between sessions, ⇧↑/⇧↓ select a range, ⌘A/Ctrl+A selects every visible one. */
	const onListKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
		if (event.target instanceof HTMLInputElement) return;
		const id = (event.target as HTMLElement).closest<HTMLElement>("[data-session-id]")?.dataset
			.sessionId;
		if (!id) return;
		if (event.key === "a" && (event.metaKey || event.ctrlKey)) {
			event.preventDefault();
			setSelection({ ids: new Set(rowOrder), anchor: id });
			return;
		}
		if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
		const next = rowOrder[rowOrder.indexOf(id) + (event.key === "ArrowDown" ? 1 : -1)];
		if (!next) return;
		event.preventDefault();
		if (event.shiftKey) {
			setSelection((current) =>
				selectSessionListRange(current, { from: id, to: next, order: rowOrder }),
			);
		}
		focusRow(next);
	};
	const onListClick = (event: MouseEvent<HTMLDivElement>) => {
		if (!(event.target as Element).closest("[data-session-id], button, input")) clearSelection();
	};
	const deleteSelection = () => {
		setDeleting([...selectedIds].flatMap((id) => sessionsById.get(id) ?? []));
		clearSelection();
	};
	const hasSelection = selectedIds.size > 0;
	useEffect(() => {
		if (!hasSelection) return;
		const onKeyDown = (event: globalThis.KeyboardEvent) => {
			if (event.key === "Escape") clearSelection();
		};
		document.addEventListener("keydown", onKeyDown);
		return () => document.removeEventListener("keydown", onKeyDown);
	}, [clearSelection, hasSelection]);
	const chrome: SessionListChrome = {
		show,
		singleWorkspaceFocus: resolvedView.focus !== null,
		// A session behind a sessions view is not the one shown.
		activeWorkSessionId: navigator.view ? null : navigator.activeWorkSessionId,
		workspaces,
		sessions: sessionsHandle,
		open,
		openPane,
		intendToOpen: prefetch.intend,
		cancelIntentToOpen: prefetch.cancel,
		activities,
		visits,
		chats,
		chatIndex,
		panesByWorkSession,
		kinds,
		unfoldedSessionIds,
		toggleUnfold,
		shortcutHints,
		selectedIds,
		selectRow,
		clearSelection,
		deleteSelection,
		hoverCardHandle,
	};

	return (
		<div data-qa-id="kilo-thread-list" className="flex min-h-0 flex-1 flex-col">
			<SessionListChromeContext value={chrome}>
				<section
					className="mb-3 flex shrink-0 flex-col gap-0.5 pt-0.5"
					aria-label="Session actions"
					data-qa-id="session-list-navigation"
				>
					<SidebarMenu className="gap-0.5">
						<SidebarMenuItem>
							<NewSessionButton />
						</SidebarMenuItem>
						<SidebarMenuItem>
							<SessionListSearch
								sessions={sessions}
								workspaces={workspaces}
								onSelectSession={open}
								onSelectWorkspace={(id) => updateView({ focus: id })}
							/>
						</SidebarMenuItem>
					</SidebarMenu>
				</section>
				<section aria-label="Sessions" className="flex min-h-0 min-w-0 flex-1 flex-col">
					<div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
						<div
							data-qa-id="session-list-grouping-header"
							className="hover:bg-sidebar-accent focus-within:bg-sidebar-accent has-[[data-popup-open]]:bg-sidebar-accent mb-1 flex h-8 min-w-0 shrink-0 items-center gap-0.5 rounded-md pr-1"
						>
							<WorkspaceFilter
								value={focus}
								unscopedValue={UNSCOPED_WORKSPACE_FOCUS}
								onValueChange={(nextFocus) => updateView({ focus: nextFocus })}
							/>
							<SessionListViewMenu
								view={resolvedView}
								groupings={groupings}
								pullRequestFilterAvailable={pullRequestFilterAvailable}
								onViewChange={updateView}
								onReset={() => {
									reset();
									setFocus(null);
								}}
								canCollapse={collapsibleKeys.length > 0}
								allCollapsed={allCollapsed}
								onCollapseAll={() => {
									if (collapsibleKeys.includes("archived")) writeSessionListArchivedExpanded(false);
									beginSectionMotion(listRef.current);
									setExpanded((current) => ({
										...current,
										...Object.fromEntries(collapsibleKeys.map((key) => [key, false])),
									}));
								}}
								onExpandAll={() => {
									if (collapsibleKeys.includes("archived")) writeSessionListArchivedExpanded(true);
									beginSectionMotion(listRef.current);
									setExpanded((current) => ({
										...current,
										...Object.fromEntries(collapsibleKeys.map((key) => [key, true])),
									}));
								}}
							/>
							<NavigatorActions />
						</div>
						<SessionListViewport
							handleRef={viewportRef}
							listRef={listRef}
							viewScope={listScope}
							entries={virtualEntries}
							unfoldedSessionIds={unfoldedSessionIds}
							renderEntry={(entry) =>
								entry.kind === "header" ? (
									<SessionShelfHeader
										tone={entry.tone}
										label={entry.label}
										count={entry.count}
										spaceBefore={entry.spaceBefore}
										workspace={workspaces.find((workspace) => workspace.id === entry.workspaceId)}
										onNewSessionInWorkspace={newSessionInWorkspace}
										expanded={entry.expanded}
										onToggle={() => {
											const nextExpanded = !entry.expanded;
											beginSectionMotion(listRef.current);
											pendingReveal.current = nextExpanded ? entry.sectionKey : null;
											if (entry.sectionKey === "archived") {
												writeSessionListArchivedExpanded(nextExpanded);
											}
											setExpanded((current) => ({
												...current,
												[entry.sectionKey]: nextExpanded,
											}));
										}}
									/>
								) : entry.kind === "empty-section" ? (
									<EmptySectionRow qaId={entry.qaId} label={entry.label} />
								) : (
									<SessionRowSlot
										session={sessionsById.get(entry.row.id)}
										workspaceIndented={entry.workspaceIndented}
										firstInSection={entry.firstInSection}
										spaceBefore={entry.spaceBefore}
									/>
								)
							}
							onKeyDown={onListKeyDown}
							onClick={onListClick}
							onScroll={() => hoverCardActionsRef.current?.close()}
						>
							{emptyLabel && sections.length === 0 ? (
								<div
									data-qa-id="session-list-empty"
									className="text-muted-foreground px-2.5 py-4 text-sm"
								>
									{emptyLabel}
								</div>
							) : null}
						</SessionListViewport>
						<SessionListHoverCard handle={hoverCardHandle} actionsRef={hoverCardActionsRef} />
						{selectedIds.size > 0 ? (
							<div
								data-qa-id="session-list-selection-hint"
								className="bg-popover text-muted-foreground mt-1 flex shrink-0 items-center gap-1.5 rounded-lg border py-1 pr-1 pl-2.5 text-xs"
							>
								<span className="flex-1">
									{selectedIds.size} selected · <Kbd>Esc</Kbd> to clear
								</span>
								<TooltipProvider delay={300}>
									<DropdownMenu>
										<MoreActionsTrigger
											aria-label="Selection actions"
											data-qa-id="session-list-selection-actions"
										/>
										<DropdownMenuContent side="top" align="end">
											<BulkMenuItems onDelete={deleteSelection} onDone={clearSelection} />
										</DropdownMenuContent>
									</DropdownMenu>
								</TooltipProvider>
							</div>
						) : null}
					</div>
				</section>
				<SessionBulkDeleteDialog
					targets={deleting}
					sessions={sessionsHandle}
					onClose={() => setDeleting(null)}
				/>
			</SessionListChromeContext>
		</div>
	);
}

/** Buttons plugins add to the list's header (kilo.work-sessions/work-session-list-action). */
function NavigatorActions() {
	const actions = useExtensions(WorkSessionListAction);
	if (actions.length === 0) return null;
	return (
		<>
			{actions.map((action) => (
				<RenderContribution key={action.key} contribution={action} />
			))}
		</>
	);
}

function NewSessionButton() {
	const workSessions = useDomainObject(WorkSessions);
	const window = useDomainObject(WorkSessionsWindow);
	const workspaces = useDomainObject(Workspaces);
	return (
		<SidebarMenuButton
			data-qa-id="new-chat"
			className="gap-2"
			onClick={() => startNewWorkSession({ workSessions, window, workspaces })}
		>
			<SquarePenIcon />
			<span>New session</span>
		</SidebarMenuButton>
	);
}

/**
 * Search filters in React rather than via cmdk: cmdk mounts every item and
 * rescans them on each keystroke, which lags with a long session history.
 * Capping each group keeps the mounted list small.
 */
const SEARCH_SESSION_RESULT_LIMIT = 50;

function matchesSearch(terms: readonly (string | null)[], query: string): boolean {
	if (!query) return true;
	return terms.some((term) => term?.toLowerCase().includes(query));
}

const SEARCH_SCOPES = ["all", "chats", "workspaces"] as const;
type SearchScope = (typeof SEARCH_SCOPES)[number];

const SEARCH_SCOPE_LABELS: Record<SearchScope, string> = {
	all: "All",
	chats: "Sessions",
	workspaces: "Workspaces",
};

function isSearchScope(value: string | undefined): value is SearchScope {
	return value === "all" || value === "chats" || value === "workspaces";
}

function searchEmptyLabel(scope: SearchScope, emptyQuery: boolean): string {
	if (!emptyQuery) return "No results.";
	if (scope !== "workspaces") return "No recent sessions.";
	return "No workspaces yet.";
}

function workspacePrimaryFolderLabel(workspace: Workspace): string | null {
	const path =
		workspace.folders.find((folder) => folder.isPrimary)?.path ?? workspace.folders[0]?.path;
	return path ? directoryBasename(path) : null;
}

type SearchRow = {
	id: string;
	title: string;
	sublabel: string | null;
	updatedAt: number;
	archived: boolean;
};

function SearchSessionItem({
	row,
	onSelect,
}: {
	row: SearchRow;
	onSelect: (row: SearchRow) => void;
}) {
	return (
		<CommandItem
			data-qa-id={`session-search-session-${row.id}`}
			value={`chat:${row.id}`}
			onSelect={() => onSelect(row)}
		>
			<MessageSquareIcon />
			<span className="min-w-0 flex-1 truncate">{row.title}</span>
			<span className="text-muted-foreground flex shrink-0 items-center gap-3 text-xs">
				{row.sublabel ? <span className="max-w-36 truncate">{row.sublabel}</span> : null}
				<span className="tabular-nums">
					<SessionRelativeTime timestamp={row.updatedAt} />
				</span>
			</span>
		</CommandItem>
	);
}

function SearchWorkspaceItem({
	workspace,
	onSelect,
}: {
	workspace: Workspace;
	onSelect: (id: string) => void;
}) {
	const glyph = workspaceGlyphColor(workspace.color);
	const sublabel = workspacePrimaryFolderLabel(workspace);
	return (
		<CommandItem
			data-qa-id={`session-search-workspace-${workspace.id}`}
			value={`workspace:${workspace.id}`}
			onSelect={() => onSelect(workspace.id)}
		>
			<FolderIcon {...(glyph ? { color: glyph } : {})} />
			<span className="min-w-0 flex-1 truncate">{workspace.name}</span>
			{sublabel ? (
				<span className="text-muted-foreground max-w-36 shrink-0 truncate text-xs">{sublabel}</span>
			) : null}
		</CommandItem>
	);
}

/** Every session as a search row, most recently updated first. */
function searchRows(
	sessions: readonly WorkSession[],
	workspaces: readonly Workspace[],
): readonly SearchRow[] {
	return sessions
		.map((session): SearchRow => ({
			id: session.id,
			title: session.title,
			sublabel: resolveSessionLocationLabel(activityOfSession(session), workspaces),
			updatedAt: session.updatedAt,
			archived: session.archived,
		}))
		.toSorted((left, right) => right.updatedAt - left.updatedAt);
}

interface SessionListSearchProps {
	sessions: readonly WorkSession[];
	workspaces: readonly Workspace[];
	onSelectSession: (sessionId: string) => void;
	onSelectWorkspace: (workspaceId: string) => void;
}

/** Search (⌘K): sessions, then archived ones, then workspaces. */
const SessionListSearch: FC<SessionListSearchProps> = ({ sessions, ...props }) => (
	// Rows are built here, apart from the query state, so typing filters them without rebuilding.
	<SessionListSearchDialog rows={searchRows(sessions, props.workspaces)} {...props} />
);

const SessionListSearchDialog: FC<
	Omit<SessionListSearchProps, "sessions"> & { rows: readonly SearchRow[] }
> = ({ rows, workspaces, onSelectSession, onSelectWorkspace }) => {
	const open = useWorkSessionSearchOpen();
	const [query, setQuery] = useState("");
	const [scope, setScope] = useState<SearchScope>("all");
	const { isUnavailable } = useWorkspacePickerSource();
	const showSessions = scope !== "workspaces";
	const showWorkspaces = scope !== "chats" && !isUnavailable;

	const [wasOpen, setWasOpen] = useState(open);
	if (wasOpen !== open) {
		setWasOpen(open);
		if (!open) {
			setQuery("");
			setScope("all");
		}
	}

	const normalizedQuery = query.trim().toLowerCase();
	const matchingRows = rows.filter((row) =>
		matchesSearch([row.title, row.sublabel], normalizedQuery),
	);
	const active = showSessions
		? matchingRows.filter((row) => !row.archived).slice(0, SEARCH_SESSION_RESULT_LIMIT)
		: [];
	const archived = showSessions
		? matchingRows.filter((row) => row.archived).slice(0, SEARCH_SESSION_RESULT_LIMIT)
		: [];
	const workspaceRows = showWorkspaces
		? workspaces.filter((workspace) =>
				matchesSearch([workspace.name, workspacePrimaryFolderLabel(workspace)], normalizedQuery),
			)
		: [];
	const emptyQuery = normalizedQuery.length === 0;
	const sessionHeading =
		scope === "all" || archived.length > 0
			? emptyQuery
				? "Recent sessions"
				: "Sessions"
			: undefined;
	const workspaceHeading = scope === "all" ? "Workspaces" : undefined;

	const selectSession = (row: SearchRow) => {
		workSessionSearch.close();
		onSelectSession(row.id);
	};
	const selectWorkspace = (id: string) => {
		workSessionSearch.close();
		onSelectWorkspace(id);
	};

	return (
		<>
			<SidebarMenuButton
				aria-label="Search"
				className="gap-2"
				data-qa-id="session-list-search"
				onClick={workSessionSearch.open}
			>
				<SearchIcon />
				<span>Search</span>
			</SidebarMenuButton>
			<CommandDialog
				open={open}
				onOpenChange={workSessionSearch.set}
				title="Search"
				description="Search sessions and workspaces"
				showCloseButton
				className="top-1/2 -translate-y-1/2 sm:max-w-2xl"
			>
				<Command label="Search sessions and workspaces" shouldFilter={false}>
					<CommandInput
						value={query}
						onValueChange={setQuery}
						placeholder="Search sessions and workspaces"
						aria-label="Search sessions and workspaces"
						data-qa-id="session-search-input"
						className="pe-10"
					/>
					<ToggleGroup
						size="sm"
						spacing={1}
						value={[scope]}
						aria-label="Search in"
						className="px-4 pt-3 pb-1"
						onMouseDown={(event) => event.preventDefault()}
						onValueChange={(value) => {
							const next = value[0];
							if (isSearchScope(next)) setScope(next);
						}}
					>
						{SEARCH_SCOPES.map((item) => (
							<ToggleGroupItem key={item} value={item} data-qa-id={`session-search-filter-${item}`}>
								{SEARCH_SCOPE_LABELS[item]}
							</ToggleGroupItem>
						))}
					</ToggleGroup>
					<CommandList className="scroll-fade-y h-96 px-2">
						<CommandEmpty>{searchEmptyLabel(scope, emptyQuery)}</CommandEmpty>
						{active.length > 0 ? (
							<CommandGroup heading={sessionHeading}>
								{active.map((row) => (
									<SearchSessionItem key={row.id} row={row} onSelect={selectSession} />
								))}
							</CommandGroup>
						) : null}
						{archived.length > 0 ? (
							<>
								{active.length > 0 ? <CommandSeparator /> : null}
								<CommandGroup heading="Archived">
									{archived.map((row) => (
										<SearchSessionItem key={row.id} row={row} onSelect={selectSession} />
									))}
								</CommandGroup>
							</>
						) : null}
						{workspaceRows.length > 0 ? (
							<>
								{active.length > 0 || archived.length > 0 ? <CommandSeparator /> : null}
								<CommandGroup
									heading={workspaceHeading}
									className="in-data-[slot=dialog-content]:**:[[cmdk-group-heading]]:px-0"
								>
									{workspaceRows.map((workspace) => (
										<SearchWorkspaceItem
											key={workspace.id}
											workspace={workspace}
											onSelect={selectWorkspace}
										/>
									))}
								</CommandGroup>
							</>
						) : null}
					</CommandList>
				</Command>
			</CommandDialog>
		</>
	);
};

interface ShelfTone {
	readonly label: string;
	readonly chevron: string;
	readonly count: string;
}

/*
 * Status and workspace shelf headers share the workspace filter's style: text-sm medium, a
 * chevron after the label and a count on the right, which session titles never
 * carry. Counts are plain numerals on the timestamps' right edge; only states
 * worth noticing keep a tinted chip.
 */
const shelfMutedTone: ShelfTone = {
	label: "text-foreground",
	chevron: "text-muted-foreground",
	count: "text-muted-foreground/70",
};

const shelfHeaderTones: Record<SessionListSection["tone"], ShelfTone> = {
	attention: {
		label: "text-warning",
		chevron: "text-warning",
		count: "bg-warning-surface text-warning min-w-4 justify-center px-1.5",
	},
	working: {
		...shelfMutedTone,
		count: "bg-info-surface text-info min-w-4 justify-center px-1.5",
	},
	done: shelfMutedTone,
	archived: shelfMutedTone,
	workspace: shelfMutedTone,
	pinned: shelfMutedTone,
	updated: shelfMutedTone,
	group: shelfMutedTone,
};

const SessionShelfHeader: FC<{
	tone: SessionListSection["tone"];
	label: string;
	count: number;
	spaceBefore: boolean;
	workspace?: Workspace | undefined;
	onNewSessionInWorkspace: (workspaceId: string) => void;
	expanded: boolean;
	onToggle: () => void;
}> = ({
	tone,
	label,
	count,
	spaceBefore,
	workspace,
	onNewSessionInWorkspace,
	expanded,
	onToggle,
}) => {
	const classes = shelfHeaderTones[tone];
	const glyph = workspaceGlyphColor(workspace?.color);
	const qaId =
		tone === "workspace" ? "session-list-workspace-toggle" : `session-list-${tone}-toggle`;

	if (tone === "workspace") {
		return (
			<div
				className={cn(
					"group/workspace-row hover:bg-sidebar-accent focus-within:bg-sidebar-accent has-[[data-popup-open]]:bg-sidebar-accent relative flex items-center rounded-md",
					spaceBefore && "mt-1",
				)}
				data-slot={`session-list-${tone}-header`}
			>
				<Button
					type="button"
					variant="ghost"
					onClick={onToggle}
					aria-expanded={expanded}
					data-qa-id={qaId}
					className={cn(
						"group/shelf h-8 min-w-0 flex-1 justify-between gap-2 border-0 bg-transparent px-2 font-medium hover:bg-transparent aria-expanded:bg-transparent",
						sidebarNavRadiusClassName,
					)}
				>
					<span
						className={cn(
							"flex min-w-0 items-center gap-2",
							workspace &&
								"group-hover/workspace-row:pr-10 group-focus-within/workspace-row:pr-10 group-has-[[data-popup-open]]/workspace-row:pr-10",
						)}
					>
						<WorkspaceFolderPill color={glyph} unscoped={!workspace} />
						<span className={cn("min-w-0 truncate text-left text-sm font-medium", classes.label)}>
							{label}
						</span>
						<ChevronDownIcon
							aria-hidden
							className={cn(
								"size-3 shrink-0 transition-transform",
								classes.chevron,
								!expanded && "-rotate-90",
							)}
						/>
					</span>
					<span
						aria-hidden
						className={cn(
							"text-2xs flex h-4 shrink-0 items-center rounded-full leading-none font-medium tabular-nums transition-opacity",
							classes.count,
							workspace &&
								"group-hover/workspace-row:opacity-0 group-focus-within/workspace-row:opacity-0 group-has-[[data-popup-open]]/workspace-row:opacity-0",
						)}
					>
						{count}
					</span>
				</Button>
				{workspace ? (
					<WorkspaceShelfActions
						workspace={workspace}
						onNewSessionInWorkspace={onNewSessionInWorkspace}
					/>
				) : null}
			</div>
		);
	}

	return (
		<div
			className={cn("flex items-center", spaceBefore && "mt-1")}
			data-slot={`session-list-${tone}-header`}
		>
			<Button
				type="button"
				variant="ghost"
				onClick={onToggle}
				aria-expanded={expanded}
				data-qa-id={qaId}
				className={cn(
					"group/shelf hover:bg-sidebar-accent h-8 min-w-0 flex-1 justify-between gap-2 border-0 bg-transparent px-2 font-medium aria-expanded:bg-transparent aria-expanded:hover:bg-sidebar-accent",
					sidebarNavRadiusClassName,
				)}
			>
				<span className="flex min-w-0 items-center gap-2">
					{tone === "pinned" ? (
						<PinIcon aria-hidden className="text-muted-foreground size-3.5 shrink-0" />
					) : null}
					<span className={cn("min-w-0 truncate text-left text-sm font-medium", classes.label)}>
						{label}
					</span>
					<ChevronDownIcon
						aria-hidden
						className={cn(
							"size-3 shrink-0 transition-transform",
							classes.chevron,
							!expanded && "-rotate-90",
						)}
					/>
				</span>
				<span
					aria-hidden
					className={cn(
						"text-2xs flex h-4 shrink-0 items-center rounded-full leading-none font-medium tabular-nums",
						classes.count,
					)}
				>
					{count}
				</span>
			</Button>
		</div>
	);
};

const WorkspaceShelfActions: FC<{
	workspace: Workspace;
	onNewSessionInWorkspace: (workspaceId: string) => void;
}> = ({ workspace, onNewSessionInWorkspace }) => {
	const { openEdit, openDelete } = useWorkspacePickerSource();

	return (
		<TooltipProvider delay={300}>
			<div
				className={workspaceHeaderActionsClassName}
				data-qa-id={`session-list-workspace-controls-${workspace.id}`}
			>
				<DropdownMenu>
					<Tooltip>
						<TooltipTrigger
							render={
								<DropdownMenuTrigger
									render={
										<Button
											type="button"
											variant="ghost"
											size="icon-xs"
											aria-label={`Workspace actions for ${workspace.name}`}
											data-qa-id={`session-list-workspace-actions-${workspace.id}`}
										/>
									}
								/>
							}
						>
							<EllipsisIcon aria-hidden className="size-3.5" />
						</TooltipTrigger>
						<TooltipContent side="bottom">More</TooltipContent>
					</Tooltip>
					<DropdownMenuContent align="end" side="right">
						<DropdownMenuItem onClick={() => openEdit(workspace)}>
							<PencilIcon />
							Edit
						</DropdownMenuItem>
						<DropdownMenuItem variant="destructive" onClick={() => openDelete(workspace)}>
							<Trash2Icon />
							Delete
						</DropdownMenuItem>
					</DropdownMenuContent>
				</DropdownMenu>
				<Tooltip>
					<TooltipTrigger
						render={
							<Button
								type="button"
								variant="ghost"
								size="icon-xs"
								aria-label={`New session in ${workspace.name}`}
								data-qa-id={`session-list-workspace-new-${workspace.id}`}
								onClick={() => onNewSessionInWorkspace(workspace.id)}
							/>
						}
					>
						<PlusIcon aria-hidden className="size-3.5" />
					</TooltipTrigger>
					<TooltipContent side="bottom">New session</TooltipContent>
				</Tooltip>
			</div>
		</TooltipProvider>
	);
};

/** Mirrors a workspace-indented row's left edge (`ml-6 px-2` = 32px) so empty notes line up with session titles. */
const EmptySectionRow: FC<{ qaId: string; label: string }> = ({ qaId, label }) => (
	<div data-qa-id={qaId} className="flex h-6 min-w-0 items-center pr-2 pl-8 select-none">
		<span className="text-muted-foreground/60 min-w-0 flex-1 truncate text-xs leading-4">
			{label}
		</span>
	</div>
);

interface SessionListViewportHandle {
	readonly scrollToIndex: (index: number) => void;
}

/**
 * The scrolling inbox and its virtualized rows. It renders the scroll element
 * itself so that element's ref is attached before the virtualizer's layout
 * effect reads it.
 */
function SessionListViewport({
	handleRef,
	listRef,
	viewScope,
	entries,
	unfoldedSessionIds,
	renderEntry,
	onKeyDown,
	onClick,
	onScroll,
	children,
}: {
	readonly handleRef: Ref<SessionListViewportHandle>;
	readonly listRef: RefObject<HTMLDivElement | null>;
	/** Changes whenever the list shows a different view (grouping, ordering, filters). */
	readonly viewScope: string;
	readonly entries: readonly VirtualSessionListEntry[];
	readonly unfoldedSessionIds: ReadonlySet<string>;
	readonly renderEntry: (entry: VirtualSessionListEntry) => ReactNode;
	readonly onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void;
	readonly onClick: (event: MouseEvent<HTMLDivElement>) => void;
	readonly onScroll: () => void;
	readonly children: ReactNode;
}) {
	"use no memo"; // useVirtualizer returns a mutable instance the compiler cannot memoize around.
	// TanStack Virtual in a component that opts out of React Compiler with "use no memo" above.
	// react-doctor-disable-next-line react-hooks-js/incompatible-library
	const virtualizer = useVirtualizer({
		count: entries.length,
		getScrollElement: () => listRef.current,
		estimateSize: (index) => {
			const entry = entries[index];
			if (!entry) return SESSION_ROW_FOLDED_PX;
			const baseSize =
				entry.kind === "header"
					? SESSION_SHELF_HEADER_PX
					: entry.kind === "empty-section"
						? SESSION_EMPTY_NOTE_PX
						: entry.archivedSection
							? SESSION_ROW_ARCHIVED_PX
							: unfoldedSessionIds.has(entry.row.id)
								? SESSION_ROW_UNFOLDED_PX
								: SESSION_ROW_FOLDED_PX;
			return baseSize + (entry.spaceBefore ? SESSION_SECTION_GAP_PX : 0);
		},
		getItemKey: (index) => entries[index]?.key ?? index,
		overscan: SESSION_LIST_OVERSCAN,
		gap: 2,
	});
	useImperativeHandle(
		handleRef,
		() => ({ scrollToIndex: (index) => virtualizer.scrollToIndex(index) }),
		[virtualizer],
	);
	// Each render's section per row and offset per entry, to glide sessions that change section.
	const previousLayout = useRef<{
		readonly scope: string;
		readonly entries: readonly VirtualSessionListEntry[];
		readonly measurements: typeof virtualizer.measurementsCache;
		readonly sections: ReadonlyMap<string, string>;
		readonly offsets: ReadonlyMap<string, number>;
	} | null>(null);
	const contentRef = useRef<HTMLUListElement>(null);
	useLayoutEffect(() => {
		const previous = previousLayout.current;
		const measurements = virtualizer.measurementsCache;
		if (previous && previous.scope === viewScope && previous.entries === entries) {
			if (previous.measurements !== measurements) {
				const offsets = new Map<string, number>();
				for (const item of measurements) offsets.set(String(item.key), item.start);
				previousLayout.current = { ...previous, measurements, offsets };
			}
			return;
		}
		const sections = new Map<string, string>();
		for (const entry of entries) {
			if (entry.kind === "row") sections.set(entry.key, entry.sectionKey);
		}
		const offsets = new Map<string, number>();
		for (const item of measurements) offsets.set(String(item.key), item.start);
		previousLayout.current = { scope: viewScope, entries, measurements, sections, offsets };
		if (!previous) return;
		if (previous.scope !== viewScope) {
			playViewChange(contentRef.current);
			return;
		}
		const moved = new Set<string>();
		for (const [key, section] of sections) {
			const was = previous.sections.get(key);
			if (was !== undefined && was !== section) moved.add(key);
		}
		if (moved.size > 0) playReorder(listRef.current, previous.offsets, offsets, moved);
	});

	return (
		// The scroll container delegates key and click events for the focusable rows inside it; it is not a control itself.
		// react-doctor-disable-next-line react-doctor/no-static-element-interactions
		<div
			ref={listRef}
			data-qa-id="session-list-inbox"
			onKeyDown={onKeyDown}
			onClick={onClick}
			onScroll={onScroll}
			className="scroll-fade no-scrollbar relative min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain"
		>
			{entries.length > 0 ? (
				<ul
					ref={contentRef}
					role="list"
					className="relative w-full min-w-0"
					style={{ height: virtualizer.getTotalSize() }}
					data-qa-id="session-list-virtual-list"
				>
					{virtualizer.getVirtualItems().map((virtualItem) => {
						const entry = entries[virtualItem.index];
						if (!entry) return null;
						return (
							<li
								key={entry.key}
								ref={virtualizer.measureElement}
								data-index={virtualItem.index}
								data-entry-key={entry.key}
								data-section-key={entry.kind === "header" ? undefined : entry.sectionKey}
								aria-posinset={virtualItem.index + 1}
								aria-setsize={entries.length}
								className="absolute top-0 left-0 w-full min-w-0 list-none"
								// --session-list-move is set only while a section opens or closes (session-list-motion).
								style={{
									transform: `translateY(${virtualItem.start}px)`,
									transition: "var(--session-list-move, none)",
								}}
							>
								{renderEntry(entry)}
							</li>
						);
					})}
				</ul>
			) : null}
			{children}
		</div>
	);
}

function SessionRowSlot({
	session,
	workspaceIndented,
	firstInSection,
	spaceBefore,
}: {
	session: WorkSession | undefined;
	workspaceIndented: boolean;
	firstInSection: boolean;
	spaceBefore: boolean;
}) {
	const {
		show,
		singleWorkspaceFocus,
		activeWorkSessionId,
		workspaces,
		sessions,
		open,
		openPane,
		intendToOpen,
		cancelIntentToOpen,
		activities,
		visits,
		chats,
		chatIndex,
		panesByWorkSession,
		kinds,
		unfoldedSessionIds,
		toggleUnfold,
		shortcutHints,
		selectedIds,
		selectRow,
		clearSelection,
		deleteSelection,
		hoverCardHandle,
	} = use(SessionListChromeContext);

	if (!session) return null;

	return (
		// Active sessions get 2px above and below (6px between rows with the list's 2px gap); archived rows stay compact.
		<div
			className={cn(
				!session.archived && "py-0.5",
				// The first session tucks up under its heading so the two read as one group.
				!session.archived && firstInSection && "pt-0",
				spaceBefore && "mt-1",
			)}
		>
			<SessionRow
				session={session}
				sessionsHandle={sessions}
				workspaceIndented={workspaceIndented}
				singleWorkspaceFocus={singleWorkspaceFocus}
				isUnfolded={unfoldedSessionIds.has(session.id)}
				onToggleUnfold={toggleUnfold}
				show={show}
				activeWorkSessionId={activeWorkSessionId}
				workspaces={workspaces}
				activities={activities}
				visits={visits}
				chats={chats}
				chatIndex={chatIndex}
				workSessionPanes={panesByWorkSession[session.id]}
				kinds={kinds}
				shortcutHint={shortcutHints.get(session.id)}
				selectedIds={selectedIds}
				onOpen={open}
				onOpenPane={openPane}
				onIntendToOpen={intendToOpen}
				onCancelIntentToOpen={cancelIntentToOpen}
				onSelectRow={selectRow}
				onClearSelection={clearSelection}
				onDeleteSelection={deleteSelection}
				hoverCardHandle={hoverCardHandle}
				renderBulkMenuItems={({ onDelete, onDone }) => (
					<BulkMenuItems onDelete={onDelete} onDone={onDone} />
				)}
			/>
		</div>
	);
}

/** Mounted while the right-click menu is open, so it reads the selection's current state. */
function BulkMenuItems({ onDelete, onDone }: { onDelete: () => void; onDone: () => void }) {
	const { selectedIds, sessions, activities, visits } = use(SessionListChromeContext);
	const targets = (sessions?.getState().workSessions ?? [])
		.filter((session) => selectedIds.has(session.id))
		.map((session) => ({
			session,
			canArchive: sessionRowCapabilities(
				session.archived,
				deriveSessionRowState(
					activities[session.id] ?? activityOfSession(session),
					lastVisitedOf(visits, session),
				),
			).canArchive,
		}));
	return (
		<SessionBulkMenuItems
			targets={targets}
			sessions={sessions}
			onDone={onDone}
			onDelete={onDelete}
		/>
	);
}
