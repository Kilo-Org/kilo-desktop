import { ContextMenu } from "@base-ui/react/context-menu";
import { CheckIcon, ChevronDownIcon, ChevronRightIcon, TerminalIcon } from "lucide-react";
import { useLayoutEffect, useRef, useState, type FC, type MouseEvent, type ReactNode } from "react";

import type { DomainObjectHandle } from "@kilo-desktop/kernel";
import {
	RenderContribution,
	dragSourceProps,
	useDomainObject,
	useExtensions,
	useKernel,
} from "@kilo-desktop/kernel/web";
import { DropdownMenuContent } from "@kilo-desktop/ui/components/dropdown-menu";
import type { HoverCardHandle } from "@kilo-desktop/ui/components/hover-card";
import { TooltipProvider } from "@kilo-desktop/ui/components/tooltip";
import { workspaceGlyphColor } from "@kilo-desktop/ui/components/workspace-picker";
import { cn } from "@kilo-desktop/ui/lib/utils";

import { ref } from "@kilo-desktop/kernel";
import { Chat } from "@kilo-desktop/plugin-core/contracts";

import {
	Panes,
	WorkSessionDecoration,
	WorkSessionObjectType,
	type WorkSessions,
	type Workspace,
	type WorkSession,
	type WorkSessionPanes,
} from "../../contracts";
import { lastVisitedOf, type LastVisited } from "../attention/last-visited";
import type { ChatsById } from "../attention/session-chats";
import { implementationOf, type PaneKinds } from "../shared/pane-kinds";
import { ShortcutHintChip } from "../shared/ShortcutHintChip";
import {
	activityOfSession,
	deriveSessionRowState,
	resolveSessionLocationLabel,
	sessionRowCapabilities,
	type SessionActivity,
	type SessionRowState,
} from "./session-activity";
import type { SessionListShowField } from "./session-list-view";
import {
	SessionRenameInput,
	SessionRowMenu,
	SessionRowMenuItems,
	useRenameState,
} from "./session-row-actions";
import {
	SESSION_ROW_STATE_LABELS,
	SessionRelativeTime,
	SessionWorkingDuration,
} from "./session-row-display";
import { captureFlip, playFlip, type FlipSnapshot } from "./session-row-flip";
import { SessionRowHoverCardTrigger, type SessionRowHoverPayload } from "./session-row-hover-card";
import { useSessionActions } from "./session-renderers";
import {
	agentTileKey,
	buildSessionRowModel,
	tabTileKey,
	type FoldedSummarySegment,
	type SessionAgentItem,
	type SessionSubagentItem,
	type SessionTabItem,
} from "./session-row-model";
import {
	ActivityTile,
	ActivityTileStack,
	hiddenStackKeys,
	STACK_OVERFLOW_FLIP_KEY,
	SwarmFaceAvatar,
	WorkspaceFolderPill,
	type ActivityTileKind,
} from "./session-row-tiles";

const MAX_VISIBLE_TABS = 3;
/** kilo.chat's command opening a subagent chat's pane (`{ workSessionId, chatId, title? }`), by id: kilo.chat sits above this plugin. */
const OPEN_SUBAGENT_COMMAND = "kilo.chat/open-subagent";
/** Matches the workspace picker's entry for sessions outside any workspace. */
const NO_WORKSPACE_LABEL = "No workspace";

/** Text that fades in behind the tiles when the row folds or unfolds (`session-row-flip`). */
const reveal = (index: number) => ({ "data-flip-reveal": index });

const rowHoverActionsClassName =
	"pointer-events-none absolute flex items-center opacity-0 group-hover/sidebar-row:pointer-events-auto group-hover/sidebar-row:opacity-100 has-[:focus-visible]:pointer-events-auto has-[:focus-visible]:opacity-100 has-[[data-popup-open]]:pointer-events-auto has-[[data-popup-open]]:opacity-100";

const rowHoverLabelFadeClassName =
	"group-hover/sidebar-row:opacity-0 group-has-[:focus-visible]/sidebar-row:opacity-0 group-has-[[data-popup-open]]/sidebar-row:opacity-0";

const TONE_CLASS: Record<FoldedSummarySegment["tone"], string> = {
	warning: "text-warning",
	info: "text-info",
	success: "text-success",
	muted: "text-muted-foreground",
	faint: "text-muted-foreground/70",
	destructive: "text-destructive",
};

function fallbackTileForRowState(rowState: SessionRowState): ActivityTileKind | null {
	switch (rowState) {
		case "approval":
			return "permission";
		case "input":
			return "question";
		case "working":
			return "working";
		case "done":
			return "unread";
		default:
			return null;
	}
}

function fallbackLabelForRowState(rowState: SessionRowState): string {
	switch (rowState) {
		case "approval":
			return "Needs permission";
		case "input":
			return "Asked a question";
		case "working":
			return "Working…";
		case "done":
			return "Finished";
		default:
			return "";
	}
}

export interface SessionRowProps {
	readonly session: WorkSession;
	readonly sessionsHandle: DomainObjectHandle<typeof WorkSessions> | null;
	readonly workspaceIndented: boolean;
	readonly singleWorkspaceFocus: boolean;
	readonly isUnfolded: boolean;
	readonly onToggleUnfold: (sessionId: string) => void;
	readonly show: readonly SessionListShowField[];
	readonly activeWorkSessionId: string | null;
	readonly workspaces: readonly Workspace[];
	readonly activities: Readonly<Record<string, SessionActivity>>;
	readonly visits: LastVisited;
	readonly chats: ChatsById;
	readonly workSessionPanes: WorkSessionPanes | undefined;
	readonly kinds: PaneKinds;
	readonly shortcutHint: string | undefined;
	readonly selectedIds: ReadonlySet<string>;
	readonly onOpen: (sessionId: string) => void;
	readonly onOpenPane: (sessionId: string, paneId: string) => void;
	readonly onIntendToOpen: (sessionId: string) => void;
	readonly onCancelIntentToOpen: () => void;
	readonly onSelectRow: (id: string, range: boolean) => void;
	readonly onClearSelection: () => void;
	readonly onDeleteSelection: () => void;
	readonly hoverCardHandle: HoverCardHandle<SessionRowHoverPayload>;
	readonly renderBulkMenuItems: (props: { onDelete: () => void; onDone: () => void }) => ReactNode;
}

/**
 * Unified work session row:
 * - Archived sessions render as a compact single line (with colored folder pill unless focused on one workspace).
 * - Active sessions render borderless on the sidebar surface in folded (2- or 3-line) or unfolded mode.
 * - Unfolding lists every open agent pane (two-line rows with nested SwarmFace subagents) followed by
 *   open non-agent tabs (single-line rows capped at 3 with an overflow link).
 */
export const SessionRow: FC<SessionRowProps> = ({
	session,
	sessionsHandle,
	workspaceIndented,
	singleWorkspaceFocus,
	isUnfolded,
	onToggleUnfold,
	show,
	activeWorkSessionId,
	workspaces,
	activities,
	visits,
	chats,
	workSessionPanes,
	kinds,
	shortcutHint,
	selectedIds,
	onOpen,
	onOpenPane,
	onIntendToOpen,
	onCancelIntentToOpen,
	onSelectRow,
	onClearSelection,
	onDeleteSelection,
	hoverCardHandle,
	renderBulkMenuItems,
}) => {
	const isSelected = selectedIds.has(session.id);
	const isBulk = isSelected && selectedIds.size > 1;
	// Fixed when the menu opens, so acting on the selection doesn't swap its items while it closes.
	const [bulkMenu, setBulkMenu] = useState(false);
	const [tabsExpanded, setTabsExpanded] = useState(false);
	const rowRef = useRef<HTMLDivElement>(null);
	// Tile positions captured just before a fold/unfold, played on the commit that applies it
	// (the toggle's state update is the next commit of this row).
	const pendingFlip = useRef<FlipSnapshot | null>(null);
	useLayoutEffect(() => {
		const snapshot = pendingFlip.current;
		if (!snapshot) return;
		pendingFlip.current = null;
		playFlip(snapshot);
	});
	const toggleUnfoldAnimated = (from: Element) => {
		pendingFlip.current = captureFlip(from);
		onToggleUnfold(session.id);
	};
	const { isRenaming, startRename, finishRename, triggerRef } = useRenameState();
	const { togglePinned, setArchived, askToDelete, dialogs } = useSessionActions(session);
	const dragSource = dragSourceProps([{ type: WorkSessionObjectType.id, id: session.id }], {
		disabled: isRenaming,
	});

	const isActive = session.id === activeWorkSessionId;
	const activity = activities[session.id] ?? activityOfSession(session);
	const lastVisitedAt = lastVisitedOf(visits, session);
	const rowState = deriveSessionRowState(activity, lastVisitedAt);
	const { isArchived } = sessionRowCapabilities(session.archived, rowState);
	const locationLabel = resolveSessionLocationLabel(activity, workspaces);
	const workspace = workspaces.find((candidate) => candidate.id === session.workspaceId);
	const workspaceColor = workspaceGlyphColor(workspace?.color);

	// `show` already drops "workspace" while one workspace is focused or rows are grouped by workspace.
	const showWorkspace = show.includes("workspace");
	const isUnscoped = locationLabel === null;
	const workspaceLabel = locationLabel ?? NO_WORKSPACE_LABEL;
	const showUpdated = show.includes("updated");
	const updatedAt = showUpdated ? session.updatedAt : undefined;

	const decorations = useExtensions(WorkSessionDecoration).filter(
		(decoration) => decoration.metadata.slot === "row",
	);
	const rowDecorations =
		show.includes("pr") && decorations.length > 0
			? decorations.map((decoration) => (
					<RenderContribution
						key={decoration.key}
						contribution={decoration}
						props={{ workSession: session }}
					/>
				))
			: null;

	const model = isArchived
		? null
		: buildSessionRowModel({
				session,
				workSessionPanes,
				chats,
				kinds,
				lastVisitedAt,
			});

	const handleHeaderClick = (event: MouseEvent<HTMLButtonElement>) => {
		if (event.metaKey || event.ctrlKey || event.shiftKey) {
			event.preventDefault();
			onSelectRow(session.id, event.shiftKey);
			return;
		}
		if (selectedIds.size > 0) onClearSelection();
		onOpen(session.id);
	};

	const contextMenuContent = (
		// Always mounted: unmounting it mid-close leaves Base UI's menu stuck open on remount.
		<DropdownMenuContent side="bottom" align="start">
			{bulkMenu ? (
				renderBulkMenuItems({ onDelete: onDeleteSelection, onDone: onClearSelection })
			) : (
				<SessionRowMenuItems
					session={session}
					onPin={togglePinned}
					onRename={startRename}
					onArchive={() => setArchived(true)}
					onRestore={() => setArchived(false)}
					onDelete={askToDelete}
				/>
			)}
		</DropdownMenuContent>
	);

	// Compact single-row Archived layout (Paper Artboards 02, 02b, 02c, 02d, 03)
	if (isArchived) {
		const showArchivedFolder = !singleWorkspaceFocus;
		return (
			<ContextMenu.Root
				onOpenChange={(isOpen) => {
					if (!isOpen) return;
					setBulkMenu(isBulk);
					if (!isSelected) onClearSelection();
				}}
			>
				<ContextMenu.Trigger
					ref={rowRef}
					data-qa-id="session-list-archived-item"
					data-session-id={session.id}
					data-active={isActive || undefined}
					data-selected={isSelected || undefined}
					{...dragSource}
					onPointerEnter={isActive ? undefined : () => onIntendToOpen(session.id)}
					onPointerLeave={onCancelIntentToOpen}
					className={cn(
						"group/sidebar-row @container/session-row relative flex h-7 w-full min-w-0 items-center rounded-md",
						isSelected
							? "bg-state-selected-strong text-sidebar-foreground"
							: isActive
								? "bg-state-selected text-sidebar-foreground"
								: "text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-foreground",
					)}
				>
					{isRenaming ? (
						<div className="flex h-7 min-w-0 flex-1 items-center px-2">
							<SessionRenameInput
								title={session.title}
								onRename={async (title) =>
									sessionsHandle?.methods.rename({ id: session.id, title })
								}
								onDone={finishRename}
							/>
						</div>
					) : (
						<SessionRowHoverCardTrigger
							handle={hoverCardHandle}
							payload={{
								session,
								title: session.title,
								activity,
								locationLabel,
								workspaceColor,
								anchor: rowRef,
							}}
							trigger={
								<button
									ref={triggerRef}
									type="button"
									data-qa-id="session-list-item-trigger"
									data-sidebar-select
									aria-current={isActive ? "page" : undefined}
									onClick={handleHeaderClick}
									className={cn(
										"focus-visible:ring-sidebar-ring flex h-full min-w-0 flex-1 items-center gap-2 rounded-md px-2 text-left outline-none focus-visible:ring-2",
										updatedAt === undefined &&
											"group-hover/sidebar-row:pr-8 group-has-[:focus-visible]/sidebar-row:pr-8 group-has-[[data-popup-open]]/sidebar-row:pr-8",
									)}
								>
									{showArchivedFolder ? (
										<WorkspaceFolderPill color={workspaceColor} unscoped={isUnscoped} dimmed />
									) : null}
									<span
										data-qa-id="session-list-item-title"
										className={cn(
											"min-w-0 flex-1 truncate text-sm leading-4.5",
											isActive
												? "text-sidebar-foreground font-medium"
												: "text-muted-foreground group-hover/sidebar-row:text-sidebar-foreground",
										)}
									>
										{session.title}
									</span>
									{updatedAt !== undefined ? (
										<span
											data-qa-id="session-list-item-updated"
											className={cn(
												"text-muted-foreground/70 shrink-0 text-xs leading-4 tabular-nums",
												rowHoverLabelFadeClassName,
											)}
										>
											<SessionRelativeTime timestamp={updatedAt} />
										</span>
									) : null}
									{isSelected ? <span className="sr-only">, selected</span> : null}
								</button>
							}
						/>
					)}
					{isRenaming ? null : (
						<TooltipProvider delay={300}>
							<span className={cn(rowHoverActionsClassName, "top-1/2 right-1 -translate-y-1/2")}>
								<SessionRowMenu
									session={session}
									onPin={togglePinned}
									onRename={startRename}
									onArchive={() => setArchived(true)}
									onRestore={() => setArchived(false)}
									onDelete={askToDelete}
								/>
							</span>
						</TooltipProvider>
					)}
					{dialogs}
				</ContextMenu.Trigger>
				{contextMenuContent}
			</ContextMenu.Root>
		);
	}

	const isQuietDone =
		rowState === null &&
		model !== null &&
		model.agents.length > 0 &&
		model.agents.every((agent) => agent.state === "idle");

	const hasActivityContent = Boolean(
		model && (model.activityTiles.length > 0 || model.foldedSummary.length > 0),
	);
	const fallbackTile = model && !hasActivityContent ? fallbackTileForRowState(rowState) : null;
	const hasFoldedActivityStrip = Boolean(model && (hasActivityContent || fallbackTile !== null));
	const effectiveUnfolded = Boolean(isUnfolded && model?.canUnfold);
	const activePaneId = isActive ? (workSessionPanes?.activePaneId ?? null) : null;

	const headerTrigger = (
		<button
			ref={triggerRef}
			type="button"
			data-qa-id="session-list-item-trigger"
			data-sidebar-select
			aria-current={isActive ? "page" : undefined}
			onClick={handleHeaderClick}
			className="focus-visible:ring-sidebar-ring flex w-full min-w-0 flex-col gap-1 rounded-sm text-left outline-none focus-visible:ring-2"
		>
			{/* Line 1: Workspace eyebrow + timestamp (All workspaces mode) */}
			{showWorkspace ? (
				<span
					data-qa-id="session-list-item-info"
					className={cn(
						"flex min-w-0 items-center justify-between gap-2",
						updatedAt === undefined &&
							!shortcutHint &&
							"group-hover/sidebar-row:pr-7 group-has-[:focus-visible]/sidebar-row:pr-7 group-has-[[data-popup-open]]/sidebar-row:pr-7",
					)}
				>
					{/* The 16px pill plus mx-px fills the activity tile's 18px slot (+ gap-2), so both muted lines share a text edge and the title hangs out as the row's lead. */}
					<span className="flex min-w-0 items-center gap-2">
						<WorkspaceFolderPill
							color={workspaceColor}
							unscoped={isUnscoped}
							dimmed={isQuietDone}
							className="mx-px"
						/>
						<span
							className={cn(
								"truncate text-xs leading-4",
								isQuietDone || isUnscoped ? "text-muted-foreground/70" : "text-muted-foreground",
							)}
						>
							{workspaceLabel}
						</span>
					</span>
					<span
						className={cn(
							"flex shrink-0 items-center justify-end gap-1.5 text-xs leading-4 tabular-nums",
							(updatedAt !== undefined || shortcutHint) && rowHoverLabelFadeClassName,
						)}
					>
						{shortcutHint ? (
							<ShortcutHintChip label={shortcutHint} />
						) : updatedAt !== undefined ? (
							<span data-qa-id="session-list-item-updated" className="text-muted-foreground/70">
								<SessionRelativeTime timestamp={updatedAt} />
							</span>
						) : null}
					</span>
				</span>
			) : null}

			{/* Line 2: Session title + PR badge (+ timestamp when eyebrow collapsed) */}
			<span
				className={cn(
					"flex min-w-0 items-center justify-between gap-2",
					!showWorkspace &&
						updatedAt === undefined &&
						rowDecorations === null &&
						!shortcutHint &&
						"group-hover/sidebar-row:pr-7 group-has-[:focus-visible]/sidebar-row:pr-7 group-has-[[data-popup-open]]/sidebar-row:pr-7",
				)}
			>
				<span
					data-qa-id="session-list-item-title"
					className={cn(
						"min-w-0 flex-1 truncate text-sm leading-4.5",
						isActive ? "font-semibold" : "font-medium",
						isActive || rowState === "approval" || rowState === "input"
							? "text-foreground"
							: isQuietDone
								? "text-foreground/80 group-hover/sidebar-row:text-foreground"
								: "text-foreground",
					)}
				>
					{session.title}
				</span>
				<span
					className={cn(
						"flex shrink-0 items-center justify-end gap-2 text-xs leading-4 tabular-nums",
						!showWorkspace &&
							(updatedAt !== undefined || rowDecorations !== null || shortcutHint) &&
							rowHoverLabelFadeClassName,
					)}
				>
					{!showWorkspace && shortcutHint ? (
						<ShortcutHintChip label={shortcutHint} />
					) : (
						<>
							{rowDecorations}
							{!showWorkspace && updatedAt !== undefined ? (
								<span data-qa-id="session-list-item-updated" className="text-muted-foreground/70">
									<SessionRelativeTime timestamp={updatedAt} />
								</span>
							) : null}
						</>
					)}
				</span>
			</span>
			{isSelected ? <span className="sr-only">, selected</span> : null}
		</button>
	);

	return (
		<ContextMenu.Root
			onOpenChange={(isOpen) => {
				if (!isOpen) return;
				setBulkMenu(isBulk);
				if (!isSelected) onClearSelection();
			}}
		>
			<ContextMenu.Trigger
				ref={rowRef}
				data-qa-id="session-list-item"
				data-session-id={session.id}
				data-active={isActive || undefined}
				data-selected={isSelected || undefined}
				data-unfolded={effectiveUnfolded || undefined}
				{...dragSource}
				onPointerEnter={isActive ? undefined : () => onIntendToOpen(session.id)}
				onPointerLeave={onCancelIntentToOpen}
				className={cn(
					"group/sidebar-row @container/session-row relative flex w-full min-w-0 flex-col rounded-md",
					workspaceIndented && "ml-6 w-[calc(100%-1.5rem)]",
					"gap-1 px-2 py-2",
					isSelected
						? "bg-state-selected-strong text-sidebar-foreground"
						: isActive
							? cn(
									"bg-state-selected text-sidebar-foreground",
									effectiveUnfolded && "ring-border-subtle/80 ring-1 ring-inset",
								)
							: effectiveUnfolded
								? "bg-state-hover text-sidebar-foreground ring-border-subtle/50 ring-1 ring-inset"
								: "bg-transparent text-sidebar-foreground hover:bg-sidebar-accent",
				)}
			>
				{isRenaming ? (
					<div className="flex h-7 min-w-0 items-center">
						<SessionRenameInput
							title={session.title}
							onRename={async (title) => sessionsHandle?.methods.rename({ id: session.id, title })}
							onDone={finishRename}
						/>
					</div>
				) : (
					<>
						<div className="relative flex min-w-0 flex-col">
							{effectiveUnfolded ? (
								headerTrigger
							) : (
								<SessionRowHoverCardTrigger
									handle={hoverCardHandle}
									payload={{
										session,
										title: session.title,
										activity,
										locationLabel,
										workspaceColor,
										anchor: rowRef,
									}}
									trigger={headerTrigger}
								/>
							)}
							<TooltipProvider delay={300}>
								<span
									className={cn(
										rowHoverActionsClassName,
										showWorkspace ? "-top-1 right-0" : "-top-0.75 right-0",
									)}
								>
									<SessionRowMenu
										session={session}
										onPin={togglePinned}
										onRename={startRename}
										onArchive={() => setArchived(true)}
										onRestore={() => setArchived(false)}
										onDelete={askToDelete}
									/>
								</span>
							</TooltipProvider>
						</div>

						{/* Line 3 (Folded): Activity Tile(s) + Summary + Unfold Chevron */}
						{!effectiveUnfolded && hasFoldedActivityStrip ? (
							<button
								type="button"
								data-qa-id={model?.canUnfold ? "session-list-item-unfold" : undefined}
								aria-expanded={model?.canUnfold ? false : undefined}
								onClick={(event) => {
									event.stopPropagation();
									if (model?.canUnfold) toggleUnfoldAnimated(event.currentTarget);
									else onOpen(session.id);
								}}
								className="focus-visible:ring-sidebar-ring group/fold flex min-w-0 items-center gap-2 rounded-sm text-left outline-none focus-visible:ring-2"
							>
								<span
									role={rowState !== null ? "status" : undefined}
									aria-label={
										rowState !== null ? SESSION_ROW_STATE_LABELS[rowState].label : undefined
									}
									data-qa-id={rowState !== null ? "session-list-item-status" : undefined}
									data-status={rowState ?? undefined}
									className="flex shrink-0 items-center"
								>
									{model && model.activityTiles.length > 0 ? (
										<ActivityTileStack tiles={model.activityTiles} />
									) : fallbackTile ? (
										<ActivityTile kind={fallbackTile} />
									) : (
										// No tile (an empty session): the slot keeps the summary on the row's text edge.
										<span aria-hidden className="size-4.5" />
									)}
								</span>
								<span className="min-w-0 flex-1 truncate text-xs leading-4" {...reveal(1)}>
									{model && model.foldedSummary.length > 0 ? (
										model.foldedSummary.map((segment, index) => (
											<span
												key={`${segment.tone}-${index}`}
												className={cn(TONE_CLASS[segment.tone], segment.medium && "font-medium")}
											>
												{segment.text}
											</span>
										))
									) : fallbackTile ? (
										<span
											className={
												rowState === "approval"
													? "text-warning"
													: rowState === "input"
														? "text-info"
														: "text-muted-foreground"
											}
										>
											{fallbackLabelForRowState(rowState)}
										</span>
									) : null}
								</span>
								{model?.canUnfold ? (
									<ChevronRightIcon
										aria-hidden
										className="text-muted-foreground/70 group-hover/fold:text-foreground size-3 shrink-0 transition-colors"
									/>
								) : null}
							</button>
						) : null}

						{/* Unfolded Body: "Show less ⌄" + Uncapped Agent Rows (+ Subagents) + Capped Tabs */}
						{effectiveUnfolded && model ? (
							<UnfoldedSessionBody
								session={session}
								model={model}
								rowState={rowState}
								activePaneId={activePaneId}
								kinds={kinds}
								tabsExpanded={tabsExpanded}
								onToggleTabsExpanded={() => setTabsExpanded((current) => !current)}
								onFold={toggleUnfoldAnimated}
								onOpenSession={() => onOpen(session.id)}
								onOpenPane={(paneId) => onOpenPane(session.id, paneId)}
							/>
						) : null}
					</>
				)}
				{dialogs}
			</ContextMenu.Trigger>
			{contextMenuContent}
		</ContextMenu.Root>
	);
};

const UnfoldedSessionBody: FC<{
	readonly session: WorkSession;
	readonly model: ReturnType<typeof buildSessionRowModel>;
	readonly rowState: SessionRowState;
	readonly activePaneId: string | null;
	readonly kinds: PaneKinds;
	readonly tabsExpanded: boolean;
	readonly onToggleTabsExpanded: () => void;
	readonly onFold: (from: Element) => void;
	readonly onOpenSession: () => void;
	readonly onOpenPane: (paneId: string) => void;
}> = ({
	session,
	model,
	rowState,
	activePaneId,
	kinds,
	tabsExpanded,
	onToggleTabsExpanded,
	onFold,
	onOpenSession,
	onOpenPane,
}) => {
	const openAgents = model.agents.filter((agent) => !agent.closed);
	const closedAgents = model.agents.filter((agent) => agent.closed);
	const showTabsDivider = model.agents.length > 0 && model.tabs.length > 0;
	const visibleTabs = tabsExpanded ? model.tabs : model.tabs.slice(0, MAX_VISIBLE_TABS);
	const hiddenTabCount = model.tabs.length - visibleTabs.length;
	const hiddenTileKeys = hiddenStackKeys(model.activityTiles);
	const tabsRevealIndex = model.agents.length + 1;
	const kernel = useKernel();
	const panes = useDomainObject(Panes);
	// A closed chat reopens through its opener (kilo.chat's agent pane for chats).
	const reopenChat = (chatId: string | undefined) => {
		onOpenSession();
		if (!chatId || !panes) return;
		void panes.methods
			.openObject({ workSessionId: session.id, ref: ref(Chat, chatId) })
			.catch(() => undefined);
	};
	// A subagent without a pane yet: kilo.chat owns the subagent pane's shape, so it opens one.
	const openSubagent = (subagent: SessionSubagentItem) => {
		if (subagent.paneId) {
			onOpenPane(subagent.paneId);
			return;
		}
		onOpenSession();
		void kernel.commands
			.execute(OPEN_SUBAGENT_COMMAND, {
				workSessionId: session.id,
				chatId: subagent.id,
				title: subagent.name,
			})
			.catch(() => undefined);
	};

	return (
		// Bleeds 4px past the row padding so child hover washes have room while their content stays on the 8px rail.
		<div data-qa-id="session-list-unfolded-body" className="-mx-1 flex min-w-0 flex-col gap-0.5">
			{rowState !== null ? (
				<span
					role="status"
					aria-label={SESSION_ROW_STATE_LABELS[rowState].label}
					data-qa-id="session-list-item-status"
					data-status={rowState}
					className="sr-only"
				/>
			) : null}

			<button
				type="button"
				data-qa-id="session-list-item-fold"
				aria-expanded
				onClick={(event) => {
					event.stopPropagation();
					onFold(event.currentTarget);
				}}
				className={cn(
					"focus-visible:ring-sidebar-ring text-muted-foreground/75 hover:bg-state-hover hover:text-foreground flex h-6 w-full items-center gap-1 rounded-sm px-1 text-xs leading-4 font-medium outline-none focus-visible:ring-2",
				)}
				{...reveal(0)}
			>
				<span>Show less</span>
				<ChevronDownIcon aria-hidden className="size-3 shrink-0 rotate-180" />
			</button>

			{model.agents.length > 0 ? (
				<div className="flex min-w-0 flex-col gap-0.5 pt-0.5">
					{openAgents.map((agent, index) => (
						<UnfoldedAgentRow
							key={agent.id}
							agent={agent}
							hiddenInStack={hiddenTileKeys.has(agentTileKey(agent))}
							revealIndex={index + 1}
							isActivePane={agent.paneId !== undefined && agent.paneId === activePaneId}
							onOpenSession={onOpenSession}
							onOpenPane={onOpenPane}
							onOpenSubagent={openSubagent}
						/>
					))}
					{/* Closed chats follow the open ones in the same list, dimmed, and reopen on click. */}
					{closedAgents.map((agent, index) => (
						<UnfoldedAgentRow
							key={agent.id}
							agent={agent}
							hiddenInStack={hiddenTileKeys.has(agentTileKey(agent))}
							revealIndex={openAgents.length + index + 1}
							isActivePane={false}
							onOpenSession={() => reopenChat(agent.chatId)}
							onOpenPane={onOpenPane}
							onOpenSubagent={openSubagent}
						/>
					))}
				</div>
			) : null}

			{model.tabs.length > 0 ? (
				<div
					className={cn(
						"flex min-w-0 flex-col gap-0.5",
						showTabsDivider ? "border-border-subtle/60 mt-1 border-t pt-1" : "pt-0.5",
					)}
				>
					{visibleTabs.map((tab, index) => (
						<UnfoldedTabRow
							key={tab.pane.id}
							session={session}
							tab={tab}
							hiddenInStack={hiddenTileKeys.has(tabTileKey(tab.pane))}
							revealIndex={tabsRevealIndex + index}
							isActivePane={tab.pane.id === activePaneId}
							kinds={kinds}
							onClick={() => onOpenPane(tab.pane.id)}
						/>
					))}
					{hiddenTabCount > 0 ? (
						<button
							type="button"
							data-qa-id="session-list-more-tabs"
							onClick={(event) => {
								event.stopPropagation();
								onToggleTabsExpanded();
							}}
							className="focus-visible:ring-sidebar-ring text-muted-foreground/75 hover:bg-state-hover hover:text-foreground flex h-6 items-center gap-1 rounded-sm pr-1 pl-7.5 text-xs font-medium outline-none focus-visible:ring-2"
						>
							<span>
								{hiddenTabCount} more {hiddenTabCount === 1 ? "tab" : "tabs"}
							</span>
							<ChevronRightIcon aria-hidden className="size-3 shrink-0" />
						</button>
					) : tabsExpanded && model.tabs.length > MAX_VISIBLE_TABS ? (
						<button
							type="button"
							data-qa-id="session-list-fewer-tabs"
							onClick={(event) => {
								event.stopPropagation();
								onToggleTabsExpanded();
							}}
							className="focus-visible:ring-sidebar-ring text-muted-foreground/75 hover:bg-state-hover hover:text-foreground flex h-6 items-center gap-1 rounded-sm pr-1 pl-7.5 text-xs font-medium outline-none focus-visible:ring-2"
						>
							<span>Show fewer tabs</span>
							<ChevronDownIcon aria-hidden className="size-3 shrink-0 rotate-180" />
						</button>
					) : null}
				</div>
			) : null}
		</div>
	);
};

function buildSubagentRollupParts(subagents: readonly SessionSubagentItem[]): {
	readonly text: string;
	readonly tone: "warning" | "info" | "muted";
}[] {
	const permissions = subagents.filter((sub) => sub.state === "permission").length;
	const questions = subagents.filter((sub) => sub.state === "question").length;
	const working = subagents.filter((sub) => sub.state === "working").length;
	const done = subagents.filter((sub) => sub.state === "done").length;

	const parts: { text: string; tone: "warning" | "info" | "muted" }[] = [];
	if (permissions > 0) {
		parts.push({
			text: permissions === 1 ? "1 needs permission" : `${permissions} need permission`,
			tone: "warning",
		});
	}
	if (questions > 0) {
		parts.push({
			text: questions === 1 ? "1 asked a question" : `${questions} asked questions`,
			tone: "info",
		});
	}
	if (working > 0) {
		parts.push({ text: `${working} working`, tone: "muted" });
	}
	if (done > 0) {
		parts.push({ text: `${done} done`, tone: "muted" });
	}
	return parts;
}

const UnfoldedAgentRow: FC<{
	readonly agent: SessionAgentItem;
	readonly hiddenInStack: boolean;
	readonly revealIndex: number;
	readonly isActivePane: boolean;
	readonly onOpenSession: () => void;
	readonly onOpenPane: (paneId: string) => void;
	readonly onOpenSubagent: (subagent: SessionSubagentItem) => void;
}> = ({
	agent,
	hiddenInStack,
	revealIndex,
	isActivePane,
	onOpenSession,
	onOpenPane,
	onOpenSubagent,
}) => {
	const hasAttentionSubagent = agent.subagents.some(
		(sub) => sub.state === "permission" || sub.state === "question",
	);
	const [subagentsOpen, setSubagentsOpen] = useState(hasAttentionSubagent);

	const activateAgent = () => {
		if (agent.paneId) onOpenPane(agent.paneId);
		else onOpenSession();
	};

	const rollupParts = agent.subagents.length > 0 ? buildSubagentRollupParts(agent.subagents) : [];

	const hasSubtitle = agent.subagents.length === 0 && Boolean(agent.subtitle);

	return (
		// One surface for the agent and its subagents, so the list reads as part of the agent it belongs to.
		// While the subagent list or its toggle is hovered, the agent's own wash steps aside. The list (gaps included,
		// hence pt-1 not mt-1) is the hover target, so passing between rows doesn't flash the agent's wash.
		<div
			data-qa-id="session-list-agent-row"
			className={cn(
				"flex min-w-0 flex-col rounded-sm px-1 py-1",
				isActivePane
					? "bg-state-selected-strong"
					: "hover:bg-state-hover has-[[data-qa-id=session-list-subagents-list]:hover]:bg-transparent has-[[data-qa-id=session-list-subagents-toggle]:hover]:bg-transparent",
			)}
		>
			<button
				type="button"
				onClick={(event) => {
					event.stopPropagation();
					activateAgent();
				}}
				className={cn(
					"focus-visible:ring-sidebar-ring flex w-full min-w-0 gap-2 rounded-sm text-left outline-none focus-visible:ring-2",
					hasSubtitle ? "items-start" : "items-center",
				)}
			>
				<span
					data-flip-key={agentTileKey(agent)}
					data-flip-from={hiddenInStack ? STACK_OVERFLOW_FLIP_KEY : undefined}
					className={cn("flex shrink-0", hasSubtitle && "mt-0.5")}
				>
					<ActivityTile
						kind={agent.tileKind}
						activeSurface={isActivePane}
						className={agent.closed && agent.state === "idle" ? "opacity-50" : undefined}
					/>
				</span>
				<span className="flex min-w-0 flex-1 flex-col gap-0.5" {...reveal(revealIndex)}>
					<span className="flex min-w-0 items-center justify-between gap-2">
						<span
							className={cn(
								"min-w-0 flex-1 truncate text-xs leading-4",
								isActivePane ? "font-semibold" : "font-medium",
								agent.closed && agent.state === "idle"
									? "text-muted-foreground/70"
									: isActivePane ||
										  agent.state === "permission" ||
										  agent.state === "question" ||
										  agent.state === "working"
										? "text-foreground"
										: "text-muted-foreground",
							)}
						>
							{agent.title}
						</span>
						<span className="text-muted-foreground/70 flex shrink-0 items-center gap-0.75 text-xs leading-4 tabular-nums">
							{agent.isDone && !agent.closed ? (
								<CheckIcon aria-hidden className="size-2.5 shrink-0" />
							) : null}
							{agent.state === "working" && agent.workingSince !== undefined ? (
								<SessionWorkingDuration workingSince={agent.workingSince} />
							) : agent.updatedAt !== undefined ? (
								<SessionRelativeTime timestamp={agent.updatedAt} />
							) : null}
						</span>
					</span>
					{hasSubtitle ? (
						<span className={cn("truncate text-xs leading-4", TONE_CLASS[agent.subtitleTone])}>
							{agent.subtitle}
						</span>
					) : null}
				</span>
			</button>

			{agent.subagents.length > 0 ? (
				<button
					type="button"
					data-qa-id="session-list-subagents-toggle"
					aria-expanded={subagentsOpen}
					onClick={(event) => {
						event.stopPropagation();
						setSubagentsOpen((current) => !current);
					}}
					// Its wash lines up with the subagent rows' (22px in) and runs to the agent's right edge.
					className="focus-visible:ring-sidebar-ring text-muted-foreground hover:bg-state-hover hover:text-foreground mt-0.5 -mr-1 ml-5.5 flex h-6 min-w-0 items-center gap-1 rounded-sm px-1 text-left text-xs leading-4 outline-none focus-visible:ring-2"
					{...reveal(revealIndex)}
				>
					{subagentsOpen ? (
						<>
							<span className="font-medium">Show less</span>
							<ChevronDownIcon aria-hidden className="size-3 shrink-0 rotate-180" />
						</>
					) : (
						<>
							<span className="min-w-0 truncate">
								{rollupParts.map((part, index) => (
									<span key={`${part.tone}-${index}`}>
										{index > 0 ? <span className="text-muted-foreground/70"> · </span> : null}
										<span className={TONE_CLASS[part.tone]}>{part.text}</span>
									</span>
								))}
							</span>
							<ChevronRightIcon aria-hidden className="text-muted-foreground/70 size-3 shrink-0" />
						</>
					)}
				</button>
			) : null}

			{agent.subagents.length > 0 && subagentsOpen ? (
				<div
					data-qa-id="session-list-subagents-list"
					// No guide line: the shared agent surface already groups these. pl-5.5 + the rows' px-1 puts avatars on the
					// "N done" text rail (26px); -mr-1 puts the timestamps back on the agent's right rail.
					className="-mr-1 flex min-w-0 flex-col gap-0.5 pt-1 pl-5.5"
					{...reveal(revealIndex + 1)}
				>
					{agent.subagents.map((subagent) => (
						<button
							key={subagent.id}
							type="button"
							data-qa-id="session-list-subagent-row"
							onClick={(event) => {
								event.stopPropagation();
								onOpenSubagent(subagent);
							}}
							className="focus-visible:ring-sidebar-ring hover:bg-state-hover flex h-6 w-full min-w-0 items-center gap-1.5 rounded-sm px-1 text-left outline-none focus-visible:ring-2"
						>
							<SwarmFaceAvatar subagentId={subagent.id} state={subagent.state} />
							<span
								// A fixed column so every status starts on the same edge.
								className={cn(
									"w-[45%] shrink-0 truncate text-xs leading-4 font-medium",
									subagent.state === "done" ? "text-muted-foreground" : "text-foreground",
								)}
							>
								{subagent.name}
							</span>
							<span
								className={cn(
									"min-w-0 flex-1 truncate text-xs leading-4",
									TONE_CLASS[subagent.statusTone],
								)}
							>
								{subagent.statusText}
							</span>
							<span className="text-muted-foreground/70 shrink-0 text-right text-xs leading-4 tabular-nums">
								{subagent.state === "working" && subagent.workingSince !== undefined ? (
									<SessionWorkingDuration workingSince={subagent.workingSince} />
								) : (
									<SessionRelativeTime timestamp={subagent.updatedAt} />
								)}
							</span>
						</button>
					))}
				</div>
			) : null}
		</div>
	);
};

const UnfoldedTabRow: FC<{
	readonly session: WorkSession;
	readonly tab: SessionTabItem;
	readonly hiddenInStack: boolean;
	readonly revealIndex: number;
	readonly isActivePane: boolean;
	readonly kinds: PaneKinds;
	readonly onClick: () => void;
}> = ({ session, tab, hiddenInStack, revealIndex, isActivePane, kinds, onClick }) => {
	const { pane, isRunning, runningSince, isTerminal } = tab;
	const impl = implementationOf(kinds.byKey.get(pane.kind));
	const Icon = impl?.icon;
	const ListDetail = impl?.listDetail;

	return (
		<button
			type="button"
			data-qa-id="session-list-tab-row"
			onClick={(event) => {
				event.stopPropagation();
				onClick();
			}}
			className={cn(
				"focus-visible:ring-sidebar-ring flex h-7 w-full min-w-0 items-center gap-2 rounded-sm px-1 text-left outline-none focus-visible:ring-2",
				isActivePane ? "bg-state-selected-strong" : "hover:bg-state-hover",
			)}
		>
			{isRunning && isTerminal ? (
				// The running terminal's tile is the one the folded stack showed; it slides here on unfold.
				<span
					data-flip-key={tabTileKey(pane)}
					data-flip-from={hiddenInStack ? STACK_OVERFLOW_FLIP_KEY : undefined}
					className="flex shrink-0"
				>
					<ActivityTile kind="terminal-running" />
				</span>
			) : (
				<span
					aria-hidden
					className={cn(
						"flex size-4.5 shrink-0 items-center justify-center rounded-[5px]",
						isRunning
							? "border-success/45 bg-muted/60 text-success border-[1.25px]"
							: "bg-muted/60 text-muted-foreground",
					)}
					{...reveal(revealIndex)}
				>
					{Icon ? (
						<Icon
							className="size-[11px]"
							{...(pane.iconKey !== undefined ? { iconKey: pane.iconKey } : {})}
							{...(pane.status !== undefined ? { status: pane.status } : {})}
						/>
					) : isTerminal ? (
						<TerminalIcon className="size-[11px]" />
					) : (
						<span className="bg-muted-foreground/40 size-1.5 rounded-full" />
					)}
				</span>
			)}

			<span
				className={cn(
					"max-w-[65%] shrink-0 truncate text-xs leading-4",
					isActivePane ? "text-foreground font-semibold" : "text-foreground/90 font-medium",
				)}
				{...reveal(revealIndex)}
			>
				{pane.title}
			</span>

			<span
				className={cn("text-muted-foreground/70 text-xs min-w-0 flex-1 truncate leading-4")}
				{...reveal(revealIndex)}
			>
				{ListDetail ? <ListDetail workSession={session} pane={pane} /> : null}
			</span>

			{isRunning && runningSince !== undefined ? (
				<span
					className={cn(
						"text-muted-foreground/70 text-xs shrink-0 text-right leading-4 tabular-nums",
					)}
					{...reveal(revealIndex)}
				>
					<SessionWorkingDuration workingSince={runningSince} />
				</span>
			) : null}
		</button>
	);
};
