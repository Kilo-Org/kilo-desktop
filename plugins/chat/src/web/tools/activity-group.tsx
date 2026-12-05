import type { PermissionRequest } from "@kilocode/client";
import { ChevronDownIcon, ChevronRightIcon } from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import {
	createContext,
	memo,
	useContext,
	type CSSProperties,
	type FC,
	type PropsWithChildren,
	type ReactNode,
} from "react";

import {
	Avatar,
	AvatarFallback,
	AvatarGroup,
	AvatarGroupCount,
} from "@kilo-desktop/ui/components/avatar";
import { CollapsibleContent, CollapsibleTrigger } from "@kilo-desktop/ui/components/collapsible";
import { Trace, TraceCollapsible } from "@kilo-desktop/ui/components/trace";
import { cn } from "@kilo-desktop/ui/lib/utils";

import { usePendingInteractions } from "../interactions/PendingInteractionsContext";
import { MarkdownText } from "../thread/markdown-text";
import { ReasoningText } from "../thread/reasoning";
import { ToolCall } from "../thread/tool-call-row";
import { useParts, useTurnScope } from "../thread/transcript-hooks";
import { reasoningText, type AssistantContent, type PartRef } from "../timeline/timeline-parts";
import type {
	ActivityGroupRow,
	ActivitySegment as TimelineSegment,
} from "../timeline/timeline-rows";
import { useDisclosure, useManualDisclosure } from "./activity-disclosure";
import { toolCallProps } from "./tool-call";
import {
	getKindMeta,
	getSegmentStats,
	soloRowHidesItself,
	type ActivityIconItem,
	type ActivityKind,
	type ActivityPart,
} from "./tool-categories";
import { DiffCounts } from "./tool-ui-shared";

export { useDisclosure };
export {
	DisclosureMemoryProvider,
	ManualDisclosureProvider,
	useHasOpenManualDisclosure,
	useManualDisclosure,
} from "./activity-disclosure";

/*
 * A run of consecutive activity in a turn (a timeline `ActivityGroup` row) on
 * shadcn's `Trace`: one subgroup per run of one kind ("Edited 2 files",
 * "Thought"), under an "N tools used" header when it holds several. While it
 * runs it previews the live subgroup; once it settles it folds. When each
 * disclosure opens comes from the pure `disclosure-machine`. Every mode
 * renders one element tree, so a tool settling never remounts the rows
 * under it.
 */

const GROUP_ANIMATION_DURATION = 200;
export const SUBGROUP_ANIMATION_DURATION = 200;
const MAX_VISIBLE_ICONS = 5;

/** Header is the whole story — expanding would reveal nothing (or a duplicate label). */
const LABEL_ONLY_ACTIVITY_KINDS: ReadonlySet<ActivityKind> = new Set([
	"asking",
	"skill",
	"reading",
	"planning",
]);

export const ActivityIconStack: FC<{
	items: ActivityIconItem[];
	className?: string;
}> = ({ items, className }) => {
	const overflow = items.length > MAX_VISIBLE_ICONS;
	const visible = overflow ? items.slice(-MAX_VISIBLE_ICONS) : items;
	return (
		<AvatarGroup className={cn("*:data-[slot=avatar]:ring-pane", className)}>
			{overflow ? (
				<AvatarGroupCount className="ring-pane size-6.5 text-xs">
					+{items.length - MAX_VISIBLE_ICONS}
				</AvatarGroupCount>
			) : null}
			{visible.map((item, index) => (
				<Avatar key={index} aria-hidden className="size-6.5">
					<AvatarFallback
						className={cn(
							"relative border-2 transition-colors motion-reduce:transition-none",
							item.colored ? item.className : "border-transparent",
							item.loading && "border-0",
						)}
					>
						<item.icon className="size-3.5" />
						{item.loading ? (
							<svg
								aria-hidden
								viewBox="0 0 28 28"
								fill="none"
								className="pointer-events-none absolute inset-0 size-full animate-spin"
							>
								<circle
									cx="14"
									cy="14"
									r="13"
									stroke="currentColor"
									strokeOpacity={0.4}
									strokeWidth="2"
									strokeLinecap="round"
									strokeDasharray="20.4 61.3"
								/>
							</svg>
						) : null}
					</AvatarFallback>
				</Avatar>
			))}
		</AvatarGroup>
	);
};

export const ActivityLabel: FC<{
	label: string;
	object?: string | undefined;
	shimmer?: boolean;
}> = ({ label, object, shimmer = false }) => {
	const split = object === undefined ? label.indexOf(" ") : -1;
	const verb = split === -1 ? label : label.slice(0, split);
	const rest = object !== undefined ? object : split === -1 ? null : label.slice(split + 1);
	return (
		<span>
			<span className={shimmer ? "shimmer shimmer-color-foreground" : undefined}>{verb}</span>
			{rest ? (
				<>
					{" "}
					<span className="opacity-60">{rest}</span>
				</>
			) : null}
		</span>
	);
};

export const ActivityDisclosureIcon: FC<{ open: boolean }> = ({ open }) => {
	const Icon = open ? ChevronDownIcon : ChevronRightIcon;
	return <Icon aria-hidden data-slot="activity-disclosure-icon" className="size-3.5 shrink-0" />;
};

/**
 * Cross-fades the group trigger's label when the header changes mode
 * (settling → "N tools used", summary ↔ "Show less"). Keyed on mode/segment
 * rather than the label string so incrementing counts within the same mode
 * (e.g. "Read 3 files" → "Read 4 files") update in place without flickering.
 * Rendered text is aria-hidden; the trigger's aria-label carries the
 * accessible name so it swaps atomically while the outgoing label is still
 * fading out.
 */
const ActivityTriggerLabel: FC<{ transitionKey: string; children: ReactNode }> = ({
	transitionKey,
	children,
}) => {
	const reduceMotion = useReducedMotion();
	return (
		<span aria-hidden className="relative block min-w-0 font-medium">
			<AnimatePresence initial={false} mode="popLayout">
				<motion.span
					key={transitionKey}
					className="block truncate"
					initial={{ opacity: 0, y: 4 }}
					animate={{ opacity: 1, y: 0 }}
					exit={{ opacity: 0, y: -4 }}
					transition={reduceMotion ? { duration: 0 } : { duration: 0.18, ease: "easeOut" }}
				>
					{children}
				</motion.span>
			</AnimatePresence>
		</span>
	);
};

export const ACTIVITY_CONTENT_ANIMATION =
	"h-(--collapsible-panel-height) overflow-hidden transition-[height] ease-[cubic-bezier(0.32,0.72,0,1)] data-[ending-style]:h-0 data-[starting-style]:h-0 motion-reduce:transition-none";

const GROUP_TRIGGER_CLASS_NAME =
	"text-muted-foreground hover:text-foreground flex max-w-full items-center gap-2 py-1 text-sm transition-colors";

export type ActivitySubgroupContextValue = {
	kind: ActivityKind;
	size: number;
};

const ActivitySubgroupContext = createContext<ActivitySubgroupContextValue | null>(null);
const ActivitySubgroupManualOpenContext = createContext<(() => void) | null>(null);

/** Size/kind of the enclosing activity subgroup, when a tool is nested under one. */
export const useActivitySubgroup = (): ActivitySubgroupContextValue | null =>
	useContext(ActivitySubgroupContext);

export const useKeepActivitySubgroupOpen = (): (() => void) | null =>
	useContext(ActivitySubgroupManualOpenContext);

/** What the group tells its subgroups. */
interface GroupMode {
	/** The furthest segment that has been live; earlier ones are done. -1 when headless. */
	readonly progress: number;
	/** The segment whose label holds while it settles. */
	readonly settlingSegment: number | null;
	/** Only the live (or settling) subgroup shows, without its own header. */
	readonly streamCollapsed: boolean;
	readonly keepOpen: (() => void) | null;
}

const NO_GROUP: GroupMode = {
	progress: -1,
	settlingSegment: null,
	streamCollapsed: false,
	keepOpen: null,
};
const GroupModeContext = createContext<GroupMode>(NO_GROUP);

/** A stored part as the category helpers read it. */
const activityPartCache = new WeakMap<object, Map<string, ActivityPart>>();
export function activityPartOf(
	part: AssistantContent | undefined,
	live: boolean,
): ActivityPart | undefined {
	if (!part) return undefined;
	if (part.type !== "tool") return { type: part.type === "reasoning" ? "reasoning" : "text" };
	const key = live ? "live" : "settled";
	let cached = activityPartCache.get(part);
	const hit = cached?.get(key);
	if (hit) return hit;
	const props = toolCallProps(part, { live, waiting: false });
	const view: ActivityPart = {
		type: "tool-call",
		toolName: props.toolName,
		toolCallId: props.toolCallId,
		args: props.args,
		result: props.result,
		isError: props.isError,
		status: props.status,
	};
	if (!cached) {
		cached = new Map();
		activityPartCache.set(part, cached);
	}
	cached.set(key, view);
	return view;
}

/** A segment's refs as positions in the group's flat part list. */
interface PlacedSegment {
	readonly segment: TimelineSegment;
	readonly index: number;
	readonly indices: readonly number[];
	/** Pending permission actually shown to the user (excludes auto-approved holds). */
	readonly visiblePendingPermission: boolean;
}

function hasVisiblePermissionFor(
	segment: TimelineSegment,
	visiblePermissions: readonly PermissionRequest[],
): boolean {
	if (!segment.pendingPermission || visiblePermissions.length === 0) return false;
	return visiblePermissions.some((request) => {
		const callId = request.source?.id;
		const messageId = request.source?.messageID;
		if (!callId) return true;
		return segment.refs.some(
			(ref) => ref.partID === callId || (messageId !== undefined && ref.messageID === messageId),
		);
	});
}

function placeSegments(
	segments: readonly TimelineSegment[],
	visiblePermissions: readonly PermissionRequest[],
): {
	refs: PartRef[];
	placed: PlacedSegment[];
} {
	const refs: PartRef[] = [];
	const placed = segments.map((segment, index) => {
		const indices = segment.refs.map((ref) => refs.push(ref) - 1);
		return {
			segment,
			index,
			indices,
			visiblePendingPermission: hasVisiblePermissionFor(segment, visiblePermissions),
		};
	});
	return { refs, placed };
}

const isSegmentLive = (entry: PlacedSegment) =>
	entry.segment.running || entry.visiblePendingPermission || entry.segment.pendingQuestion;

const segmentStats = (parts: readonly (ActivityPart | undefined)[], placed: PlacedSegment) =>
	getSegmentStats(parts as ActivityPart[], {
		kind: placed.segment.kind,
		indices: [...placed.indices],
		running: placed.segment.running,
		requiresAction: placed.visiblePendingPermission || placed.segment.pendingQuestion,
	});

const plural = (n: number, singular: string) => `${n} ${n === 1 ? singular : `${singular}s`}`;

/** An `ActivityGroup` timeline row. `rowKey` scopes what it remembers. */
export const ActivityGroup = memo(function ActivityGroup({ row }: { row: ActivityGroupRow }) {
	const { live } = useTurnScope();
	const { permissions: visiblePermissions } = usePendingInteractions();
	const { refs, placed } = placeSegments(row.segments, visiblePermissions);
	const stored = useParts(refs);
	const parts = stored.map((part) => activityPartOf(part, live));
	const pendingPermission = placed.some((entry) => entry.visiblePendingPermission);

	const activeSegment = placed.findLast((entry) => isSegmentLive(entry));
	const activeShouldExpand =
		activeSegment !== undefined &&
		(activeSegment.segment.kind === "thinking" ||
			activeSegment.segment.refs.length > 1 ||
			pendingPermission);
	const { state, view, toggle } = useDisclosure(
		row.key,
		activeSegment
			? { start: activeSegment.index, end: activeSegment.index, expands: activeShouldExpand }
			: null,
	);
	const [, setManual] = useManualDisclosure(row.key);
	const setUserOpen = (open: boolean) => {
		toggle(open);
		setManual(open);
	};
	// Only a segment at or past the furthest one that has been live is live.
	const streaming = view.live;
	const liveSegment = streaming
		? placed.find((entry) => entry.index === state.lastActive.furthest)
		: undefined;
	const manual = state.manual;
	const open = view.open;

	// One subgroup is already a collapsible (thinking, or a single tool kind).
	// Wrapping it in "N tools used" would force a second expand for the same row.
	const headless = placed.length <= 1;
	const preview = !headless && streaming && manual !== true;
	const compactSegment = !headless && !streaming && manual !== true ? state.lastActive.start : null;
	const settlingSegment = view.settlingStart !== null ? compactSegment : null;
	const settling =
		settlingSegment !== null ? placed.find((entry) => entry.index === settlingSegment) : undefined;
	const toolCount = placed.reduce(
		(n, entry) => (entry.segment.kind === "thinking" ? n : n + entry.indices.length),
		0,
	);
	const summaryLabel = `${plural(toolCount, "tool")} used`;
	const triggerLabel = settling
		? getKindMeta(settling.segment.kind).doneLabel(segmentStats(parts, settling))
		: open
			? "Show less"
			: summaryLabel;
	const transitionKey = settling
		? `settling:${settling.segment.kind}:${settling.index}`
		: open
			? "expanded"
			: "summary";
	const iconItems = placed.map((entry) => {
		const meta = getKindMeta(entry.segment.kind);
		return { icon: meta.icon, label: meta.label, className: meta.circleClassName };
	});
	const mode: GroupMode = {
		progress: headless ? -1 : state.lastActive.furthest,
		settlingSegment: compactSegment,
		streamCollapsed: preview || compactSegment !== null,
		keepOpen: preview ? null : () => setUserOpen(true),
	};

	return (
		<GroupModeContext.Provider value={mode}>
			<Trace data-slot="activity-group" className="gap-0">
				<TraceCollapsible
					open={headless || (preview ? activeShouldExpand : open)}
					style={{ "--animation-duration": `${GROUP_ANIMATION_DURATION}ms` } as CSSProperties}
					onOpenChange={(next) => {
						// The streaming preview's header pins the group open.
						setUserOpen(preview || next);
					}}
				>
					{headless ? null : preview ? (
						<CollapsibleTrigger className={GROUP_TRIGGER_CLASS_NAME}>
							<ActivityIconStack
								items={iconItems.map((item, index) => ({
									...item,
									colored: index === liveSegment?.index,
									loading: index === liveSegment?.index,
								}))}
								className="-space-x-1"
							/>
							<span className="min-w-0 truncate font-medium">
								<ActivityLabel
									label={
										liveSegment
											? getKindMeta(liveSegment.segment.kind).liveLabel(
													segmentStats(parts, liveSegment),
												)
											: summaryLabel
									}
									shimmer={liveSegment !== undefined}
								/>
							</span>
							<ActivityDisclosureIcon open={activeShouldExpand} />
						</CollapsibleTrigger>
					) : (
						<CollapsibleTrigger aria-label={triggerLabel} className={GROUP_TRIGGER_CLASS_NAME}>
							{open && !settling ? null : (
								<ActivityIconStack
									items={
										settling
											? iconItems.map((item, index) => ({
													...item,
													colored: index === settling.index,
													loading: false,
												}))
											: iconItems
									}
									className="-space-x-1"
								/>
							)}
							<ActivityTriggerLabel transitionKey={transitionKey}>
								{open && !settling ? "Show less" : <ActivityLabel label={triggerLabel} />}
							</ActivityTriggerLabel>
							{settling?.segment.diffStats ? <DiffCounts {...settling.segment.diffStats} /> : null}
							<ActivityDisclosureIcon open={open} />
						</CollapsibleTrigger>
					)}
					<CollapsibleContent
						className={
							headless
								? undefined
								: cn(ACTIVITY_CONTENT_ANIMATION, "duration-(--animation-duration)")
						}
					>
						<div className={headless ? undefined : "mt-1 flex flex-col gap-0.5 pb-1"}>
							{placed.map((entry) => (
								<ActivitySubgroup
									key={entry.index}
									rowKey={row.key}
									placed={entry}
									parts={parts}
									stored={stored}
								/>
							))}
						</div>
					</CollapsibleContent>
				</TraceCollapsible>
			</Trace>
		</GroupModeContext.Provider>
	);
});

/** One run of one kind inside an activity group. */
const ActivitySubgroup = memo(function ActivitySubgroup({
	rowKey,
	placed,
	parts,
	stored,
}: {
	rowKey: string;
	placed: PlacedSegment;
	parts: readonly (ActivityPart | undefined)[];
	stored: readonly (AssistantContent | undefined)[];
}) {
	const { segment, index, indices, visiblePendingPermission } = placed;
	const { kind } = segment;
	const group = useContext(GroupModeContext);
	const canBeActive = index >= group.progress;
	const requiresAction = visiblePendingPermission || segment.pendingQuestion;
	const statusActive = canBeActive && (segment.running || requiresAction);
	const expands = kind === "thinking" || indices.length > 1;
	const { state, view, toggle } = useDisclosure(
		`${rowKey}:${index}`,
		statusActive ? { start: index, end: index, expands } : null,
	);
	const setToggled = (open: boolean) => {
		toggle(open);
		if (open) group.keepOpen?.();
	};
	const isSettlingSegment = group.settlingSegment === index;
	const open =
		(canBeActive && requiresAction) || (state.manual ?? (isSettlingSegment || view.open));
	const streamCollapsed = group.streamCollapsed;
	const stats = segmentStats(parts, placed);
	const meta = getKindMeta(kind);
	const active = statusActive;
	const soloPart = indices.length === 1 ? parts[indices[0]!] : undefined;
	const runningTerminalHasCommand =
		kind === "terminal" &&
		segment.running &&
		soloPart?.type === "tool-call" &&
		typeof (soloPart.args as { command?: unknown } | undefined)?.command === "string" &&
		((soloPart.args as { command: string }).command.trim().length ?? 0) > 0;

	if (streamCollapsed && !statusActive && !isSettlingSegment) return null;

	// A single label-only activity is fully described by its header. Multiple
	// items need a disclosure for their child list; asking is the exception
	// because its questionnaire renders outside the activity group.
	// While the stream row is collapsed, the parent ActivityGroup owns the icon
	// and only expands for thinking, multi-item segments, or a visible pending
	// permission — solo non-expanding subgroups (like a running terminal command
	// that stays manually expandable outside preview mode) must stay unmounted
	// so their detail body does not flash while the outer collapsible closes.
	const labelOnly =
		(LABEL_ONLY_ACTIVITY_KINDS.has(kind) && (kind === "asking" || stats.count === 1)) ||
		(kind !== "thinking" && segment.running && !runningTerminalHasCommand) ||
		(stats.count === 1 && !runningTerminalHasCommand && soloRowHidesItself(kind, soloPart));
	const streamExpandable = kind === "thinking" || indices.length > 1 || visiblePendingPermission;
	if (streamCollapsed && (!streamExpandable || (labelOnly && indices.length <= 1))) return null;

	const label = active ? meta.liveLabel(stats) : meta.doneLabel(stats);
	const disclosure = !labelOnly && !streamCollapsed;
	const contentOpen = streamCollapsed
		? true
		: labelOnly
			? kind !== "asking" && indices.length > 1
			: open;
	const children = indices.map((at) => {
		const part = stored[at];
		if (!part) return null;
		if (part.type === "reasoning") {
			return <MarkdownText key={at} text={reasoningText(part.text)} streaming={segment.running} />;
		}
		if (part.type !== "tool") return null;
		return (
			<ToolCall
				key={part.id}
				tool={part}
				stepId={placed.segment.refs[indices.indexOf(at)]!.messageID}
			/>
		);
	});

	// One element tree whether the subgroup is a bare row, a streamed list or a
	// disclosure: a tool finishing turns its label-only row into a disclosure,
	// and a different tree would remount the rows under it.
	return (
		<ActivitySubgroupContext.Provider value={{ kind, size: indices.length }}>
			<ActivitySubgroupManualOpenContext.Provider value={() => setToggled(true)}>
				<TraceCollapsible
					open={contentOpen}
					style={{ "--animation-duration": `${SUBGROUP_ANIMATION_DURATION}ms` } as CSSProperties}
					onOpenChange={setToggled}
					data-slot="activity-subgroup"
					data-kind={kind}
				>
					{streamCollapsed ? null : disclosure ? (
						<CollapsibleTrigger className="text-muted-foreground hover:text-foreground flex max-w-full items-center gap-2 py-1 text-sm transition-colors">
							<ActivityIconStack
								items={[
									{
										icon: meta.icon,
										label: meta.label,
										className: meta.circleClassName,
										colored: active || open,
										loading: canBeActive && segment.running,
									},
								]}
							/>
							<span className="min-w-0 truncate font-medium">
								<ActivityLabel label={label} shimmer={segment.running} />
							</span>
							{segment.diffStats ? <DiffCounts {...segment.diffStats} /> : null}
							<ActivityDisclosureIcon open={open} />
						</CollapsibleTrigger>
					) : (
						<div className="text-muted-foreground flex items-center gap-2 py-1 text-sm">
							<ActivityIconStack
								items={[
									{
										icon: meta.icon,
										label: meta.label,
										className: meta.circleClassName,
										colored: active,
										loading: active,
									},
								]}
							/>
							<span className="min-w-0 truncate font-medium">
								<ActivityLabel
									label={label}
									object={kind === "skill" ? (stats.skill ?? "") : undefined}
									shimmer={active}
								/>
							</span>
						</div>
					)}
					<CollapsibleContent
						className={
							disclosure
								? cn(ACTIVITY_CONTENT_ANIMATION, "duration-(--animation-duration)")
								: undefined
						}
					>
						{kind === "thinking" && !labelOnly ? (
							<ThinkingStreamText streaming={segment.running}>{children}</ThinkingStreamText>
						) : (
							<div className="border-border-subtle mt-0.5 mb-1 ml-[12.5px] flex flex-col border-l pl-3">
								{children}
							</div>
						)}
					</CollapsibleContent>
				</TraceCollapsible>
			</ActivitySubgroupManualOpenContext.Provider>
		</ActivitySubgroupContext.Provider>
	);
});

/**
 * Thinking segments reuse the reasoning scroll box — capped height with
 * bottom-pinning while streaming and scroll-aware edge fades — inside the
 * subgroup's bordered rail.
 */
const ThinkingStreamText: FC<PropsWithChildren<{ streaming: boolean }>> = ({
	streaming,
	children,
}) => (
	<ReasoningText
		pinning={streaming}
		className="scroll-fade border-border-subtle text-muted-foreground mt-0.5 mb-1 ml-[12.5px] border-l ps-3 text-sm"
	>
		{children}
	</ReasoningText>
);
