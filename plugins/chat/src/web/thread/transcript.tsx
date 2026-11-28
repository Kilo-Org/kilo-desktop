import { defaultRangeExtractor, useVirtualizer, type Virtualizer } from "@tanstack/react-virtual";
import {
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
	type ComponentProps,
	type FC,
	type ReactNode,
	type RefObject,
} from "react";

import { useFindScopeOpen } from "@kilo-desktop/ui/components/find-bar";
import {
	MessageScrollerContent,
	MessageScrollerItem,
	MessageScrollerProvider,
	useMessageScroller,
	useMessageScrollerScrollable,
} from "@kilo-desktop/ui/components/message-scroller";
import { useStableCallback } from "@kilo-desktop/ui/hooks/use-stable";
import { cn } from "@kilo-desktop/ui/lib/utils";

import type { PlanThreadProjection } from "../plan/plan-projection";
import {
	isPlanReadyAt,
	usePlanHiddenCallIds,
	usePlanProjectionOf,
} from "../plan/use-plan-thread-projection";
import { useChatSessionId } from "../runtime/store/chat-session";
import { useSessionSlice } from "../runtime/store/hooks";
import type { ChatSession } from "../runtime/store/types";
import { useSubagentActivity } from "../subagents/SubagentActivityContext";
import { buildTimelineRows, type TimelineRow } from "../timeline/timeline-rows";
import { buildTranscriptItems, type TranscriptItem } from "../timeline/transcript-items";
import { DisclosureMemoryProvider } from "../tools/activity-disclosure";
import { isStandaloneToolIn, useToolRenderers, type ToolRendering } from "../tools/tool-renderers";
import { OlderHistoryStatus } from "./older-history-status";
import { LiveTurnsProvider, TranscriptRow } from "./timeline-row";
import type { TurnScope } from "./transcript-hooks";
import { TranscriptViewportContext, type TranscriptViewport } from "./transcript-viewport";

/*
 * The transcript: the shown chat's timeline rows from the window's
 * `ChatStore`, virtualized (TanStack Virtual) inside the pane's scroller.
 * Rows keep their identity while they show the same thing, so a streamed
 * token re-renders one row. The scroller is shadcn's `MessageScroller`, set
 * up as its docs describe for virtualization: its viewport is the
 * virtualizer's scroll element and the virtualizer owns the rows, so the
 * scroller owns following the live edge (`autoScroll`: it follows while the
 * reader is at the end, the reader's own scrolling releases it) and the
 * jump-to-end control, while the transcript keeps the per-row work the
 * scroller does only for its own items: holding the first shown row when
 * older ones are prepended, and jumping to a turn. While the find bar
 * searches every row renders, so the browser's find sees the whole loaded
 * transcript.
 */

const ESTIMATED_ROW_HEIGHT = 96;
const OVERSCAN = 8;

const NO_ITEMS: readonly TranscriptItem[] = [];

interface TranscriptModel {
	readonly items: readonly TranscriptItem[];
	readonly scopes: ReadonlyMap<string, TurnScope>;
	readonly firstTurnId: string | undefined;
	readonly outboxCount: number;
}

const isTurnRow = (row: TimelineRow) => row.type !== "Compaction" && row.type !== "TurnDivider";

const EMPTY_MODEL: TranscriptModel = {
	items: NO_ITEMS,
	scopes: new Map(),
	firstTurnId: undefined,
	outboxCount: 0,
};

interface ModelInput {
	readonly session: ChatSession | null;
	readonly hiddenPlanCallIds: ReadonlySet<string>;
	readonly plans: PlanThreadProjection;
	readonly renderers: ReadonlyMap<string, ToolRendering>;
	readonly hasActiveSubagents: boolean;
}

/**
 * Builds a transcript's model from each input, reusing the previous build's
 * rows, items and turn scopes where they show the same thing; one per
 * mounted transcript.
 */
class TranscriptModelBuilder {
	#rows: readonly TimelineRow[] | undefined;
	#items: readonly TranscriptItem[] | undefined;
	#model: TranscriptModel | undefined;

	build({
		session,
		hiddenPlanCallIds,
		plans,
		renderers,
		hasActiveSubagents,
	}: ModelInput): TranscriptModel {
		if (!session) return EMPTY_MODEL;
		const lastStep = session.messages.findLast((message) => message.type === "assistant");
		// A ready plan ends its turn: Kilo keeps the chat busy through the follow-up,
		// but that run belongs to the next turn.
		const running =
			(session.status.running && !isPlanReadyAt(plans, lastStep?.id)) || hasActiveSubagents;
		const rows = buildTimelineRows(
			{
				messages: session.messages,
				hiddenCount: session.hiddenCount,
				outbox: session.outbox,
				interactions: session.interactions,
				revertBoundary: session.info?.revert?.messageID,
				running,
			},
			{ previous: this.#rows, hiddenPlanCallIds, isStandaloneTool: isStandaloneToolIn(renderers) },
		);
		this.#rows = rows;
		const items = buildTranscriptItems(rows, { live: running, previous: this.#items });
		this.#items = items;

		let latestTurn: string | undefined;
		let firstTurnId: string | undefined;
		for (const row of rows) {
			if (!isTurnRow(row)) continue;
			latestTurn = row.turnId;
			firstTurnId ??= row.turnId;
		}
		const scopes = new Map<string, TurnScope>();
		for (const item of items) {
			if (scopes.has(item.turnId)) continue;
			const latest = item.turnId === latestTurn;
			const live = running && latest;
			const previous = this.#model?.scopes.get(item.turnId);
			scopes.set(
				item.turnId,
				previous && previous.live === live && previous.latest === latest
					? previous
					: { turnId: item.turnId, live, latest },
			);
		}
		this.#model = { items, scopes, firstTurnId, outboxCount: session.outbox.length };
		return this.#model;
	}
}

/** The transcript items for the session, rebuilt on each change while reusing unchanged ones. */
function useTranscriptModel(sessionId: string | undefined): TranscriptModel {
	const [builder] = useState(() => new TranscriptModelBuilder());
	return builder.build({
		session: useSessionSlice<ChatSession | null>(sessionId, (current) => current, null),
		hiddenPlanCallIds: usePlanHiddenCallIds(sessionId),
		plans: usePlanProjectionOf(sessionId),
		renderers: useToolRenderers(),
		hasActiveSubagents: useSubagentActivity().hasActiveSubagents,
	});
}

interface ScrollAnchor {
	readonly key: string;
	readonly offset: number;
}

/** Keeps the first row in view where it was when older rows are shown above it. */
function usePreserveOnPrepend(
	viewportRef: RefObject<HTMLDivElement | null>,
	virtualizer: Virtualizer<HTMLDivElement, Element>,
	items: readonly TranscriptItem[],
	following: () => boolean,
) {
	const anchor = useRef<ScrollAnchor | null>(null);
	const firstKey = useRef<string | undefined>(items[0]?.key);
	useLayoutEffect(() => {
		const viewport = viewportRef.current;
		if (!viewport) return;
		const record = () => {
			const top = viewport.scrollTop;
			const first = virtualizer.getVirtualItems().find((item) => item.end > top);
			const item = first ? items[first.index] : undefined;
			anchor.current = item && first ? { key: item.key, offset: first.start - top } : null;
		};
		viewport.addEventListener("scroll", record, { passive: true });
		return () => viewport.removeEventListener("scroll", record);
	}, [items, viewportRef, virtualizer]);
	useLayoutEffect(() => {
		const previousFirst = firstKey.current;
		firstKey.current = items[0]?.key;
		const held = anchor.current;
		const viewport = viewportRef.current;
		if (!held || !viewport || following() || previousFirst === items[0]?.key) return;
		const index = items.findIndex((item) => item.key === held.key);
		if (index <= 0) return;
		const start = virtualizer.getOffsetForIndex(index, "start")?.[0];
		if (start !== undefined) viewport.scrollTop = start - held.offset;
	}, [following, items, viewportRef, virtualizer]);
}

/** Follows the end again when the person sends a prompt from this window. */
function useFollowOnSend(outboxCount: number, scrollToEnd: (behavior?: ScrollBehavior) => void) {
	const seen = useRef(outboxCount);
	useEffect(() => {
		const grew = outboxCount > seen.current;
		seen.current = outboxCount;
		if (grew) scrollToEnd("smooth");
	}, [outboxCount, scrollToEnd]);
}

/**
 * Holds the view on the end while it follows, in the same frame the rows
 * grow. The scroller follows too, but a frame later (it reacts to its
 * content's resize in an animation frame), so each streamed token painted
 * once with the end below the fold before the scroller caught up, and the
 * scrollbar flickered with it. A reader's upward scroll releases the hold
 * until they are back at the end; the scroller's `following` covers jumps.
 */
function useStickToEnd(
	viewportRef: RefObject<HTMLDivElement | null>,
	following: () => boolean,
): () => void {
	const pinned = useRef(true);
	useLayoutEffect(() => {
		const viewport = viewportRef.current;
		if (!viewport) return;
		let lastTop = viewport.scrollTop;
		let lastHeight = viewport.scrollHeight;
		const onScroll = () => {
			const atEnd = viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight <= 1;
			if (atEnd) pinned.current = true;
			else if (viewport.scrollTop < lastTop && viewport.scrollHeight === lastHeight) {
				pinned.current = false;
			}
			lastTop = viewport.scrollTop;
			lastHeight = viewport.scrollHeight;
		};
		viewport.addEventListener("scroll", onScroll, { passive: true });
		return () => viewport.removeEventListener("scroll", onScroll);
	}, [viewportRef]);
	return useStableCallback(() => {
		const viewport = viewportRef.current;
		if (!viewport || !pinned.current || !following()) return;
		const end = viewport.scrollHeight - viewport.clientHeight;
		if (end - viewport.scrollTop > 0.5) viewport.scrollTop = end;
	});
}

interface TranscriptProps {
	/** The `MessageScrollerViewport` the caller renders `body` in. */
	viewportRef: RefObject<HTMLDivElement | null>;
	header?: ReactNode;
	/** After the rows, inside the scroller's content (the composer inset). */
	footer?: ReactNode;
	children: (viewport: TranscriptViewport, body: ReactNode) => ReactNode;
}

/**
 * The shown chat's transcript inside `viewportRef`'s scroller: `children`
 * place `body` in a `MessageScrollerViewport`.
 */
export const Transcript: FC<TranscriptProps> = (props) => (
	<MessageScrollerProvider autoScroll defaultScrollPosition="end">
		<TranscriptBody {...props} />
	</MessageScrollerProvider>
);

/**
 * The space below a row. A turn's header sits close to what it heads: the
 * live "Working for …" banner over its work, and the settled "Worked for …"
 * fold (which carries its own margin) over the answer.
 */
function rowSpacing(item: TranscriptItem): string {
	switch (item.type) {
		case "TurnWorking":
			return "pb-2";
		case "TurnWorkFold":
			return "pb-0";
		default:
			return "pb-4";
	}
}

const toScrollBehavior = (behavior: ScrollBehavior): ScrollBehavior =>
	behavior === "instant" ? "auto" : behavior;

const TranscriptBody: FC<TranscriptProps> = ({ viewportRef, header, footer, children }) => {
	"use no memo"; // useVirtualizer mutates one instance in place; memoized readers would show stale rows.
	const sessionId = useChatSessionId();
	const { items, scopes, firstTurnId, outboxCount } = useTranscriptModel(sessionId);
	const finding = useFindScopeOpen();
	const scroller = useMessageScroller();
	const atEnd = !useMessageScrollerScrollable().end;
	const atEndRef = useRef(atEnd);
	useLayoutEffect(() => {
		atEndRef.current = atEnd;
	}, [atEnd]);
	const following = useStableCallback(() => atEndRef.current);
	const scrollToEnd = useStableCallback((behavior: ScrollBehavior = "auto") => {
		scroller.scrollToEnd({ behavior: toScrollBehavior(behavior) });
	});
	const stickToEnd = useStickToEnd(viewportRef, following);
	const [height, setHeight] = useState(0);
	const [element, setElement] = useState<HTMLDivElement | null>(null);
	// TanStack Virtual in a component that opts out of React Compiler with "use no memo" above.
	// react-doctor-disable-next-line react-hooks-js/incompatible-library
	const virtualizer = useVirtualizer<HTMLDivElement, Element>({
		count: items.length,
		getScrollElement: () => viewportRef.current,
		estimateSize: () => ESTIMATED_ROW_HEIGHT,
		overscan: OVERSCAN,
		getItemKey: (index) => items[index]?.key ?? index,
		// The last row (the live turn's end) stays mounted, so its timers and
		// disclosures keep running while the reader is scrolled away.
		rangeExtractor: (range) => {
			const indexes = defaultRangeExtractor(range);
			const last = range.count - 1;
			return last >= 0 && !indexes.includes(last) ? [...indexes, last] : indexes;
		},
		enabled: !finding,
		// Row positions and the total height are written as rows resize, in the
		// frame they resize, rather than in a later render.
		directDomUpdates: true,
		onChange: stickToEnd,
	});
	// New rows render before they are measured; hold the end through that too.
	useLayoutEffect(() => {
		if (!finding) stickToEnd();
	});
	usePreserveOnPrepend(viewportRef, virtualizer, items, following);
	useFollowOnSend(outboxCount, scrollToEnd);
	useLayoutEffect(() => {
		const viewport = viewportRef.current;
		setElement(viewport);
		if (!viewport || typeof ResizeObserver === "undefined") return;
		const publish = () => setHeight(viewport.clientHeight);
		publish();
		const observer = new ResizeObserver(publish);
		observer.observe(viewport);
		return () => observer.disconnect();
	}, [viewportRef]);

	// A jump goes through the scroller (`scrollToMessage` on the turn's first
	// row, a `MessageScrollerItem`), which releases its follow. A row the
	// virtualizer hasn't mounted is scrolled into range first, with the follow
	// released (`scrollToStart` frees it) so a growing end can't pull the
	// view back before the row mounts.
	const scrollToTurn = (turnId: string, behavior: ScrollBehavior = "smooth") => {
		const index = items.findIndex((item) => item.turnId === turnId);
		if (index < 0) return false;
		const options = { align: "start", behavior: toScrollBehavior(behavior) } as const;
		if (scroller.scrollToMessage(turnId, options)) return true;
		if (finding) return false;
		scroller.scrollToStart({ behavior: "auto" });
		virtualizer.scrollToIndex(index, { align: "start" });
		requestAnimationFrame(() => {
			scroller.scrollToMessage(turnId, { ...options, behavior: "auto" });
		});
		return true;
	};

	const firstRowOfTurn = new Set<number>();
	{
		let previousTurn: string | undefined;
		items.forEach((item, index) => {
			if (item.turnId !== previousTurn) firstRowOfTurn.add(index);
			previousTurn = item.turnId;
		});
	}

	/** A row's frame; a turn's first row is the scroller's item for jumps to the turn. */
	const frame = (
		key: string | number | bigint,
		index: number,
		item: TranscriptItem,
		props: ComponentProps<"div">,
	) =>
		firstRowOfTurn.has(index) ? (
			<MessageScrollerItem
				key={String(key)}
				{...props}
				data-index={index}
				messageId={item.turnId}
				className={cn(
					"[contain-intrinsic-size:none] [content-visibility:visible]",
					props.className,
				)}
			>
				{row(item)}
			</MessageScrollerItem>
		) : (
			<div key={String(key)} {...props} data-index={index} data-message-id={item.turnId}>
				{row(item)}
			</div>
		);

	const row = (item: TranscriptItem) => (
		<TranscriptRow
			item={item}
			scope={scopes.get(item.turnId)!}
			first={item.turnId === firstTurnId}
		/>
	);

	const body = (
		<MessageScrollerContent
			data-slot="transcript-content"
			className="h-auto min-h-0 gap-0"
			aria-busy={[...scopes.values()].some((scope) => scope.live) || undefined}
		>
			{header}
			<OlderHistoryStatus showAll={finding} />
			{finding ? (
				<div data-slot="transcript-rows" className="flex flex-col">
					{items.map((item, index) =>
						frame(item.key, index, item, { className: rowSpacing(item) }),
					)}
				</div>
			) : (
				<div data-slot="transcript-rows" className="relative w-full" ref={virtualizer.containerRef}>
					{virtualizer.getVirtualItems().map((virtual) => {
						const item = items[virtual.index];
						if (!item) return null;
						return frame(virtual.key, virtual.index, item, {
							ref: virtualizer.measureElement,
							className: cn("absolute top-0 left-0 w-full", rowSpacing(item)),
						});
					})}
				</div>
			)}
			{footer}
		</MessageScrollerContent>
	);

	const viewport: TranscriptViewport = {
		element,
		height,
		scrollToTurn,
		scrollToEnd,
		atEnd,
	};

	return (
		<TranscriptViewportContext.Provider value={viewport}>
			<DisclosureMemoryProvider>
				<LiveTurnsProvider>{children(viewport, body)}</LiveTurnsProvider>
			</DisclosureMemoryProvider>
		</TranscriptViewportContext.Provider>
	);
};

/**
 * For a `MessageScrollerViewport` holding a transcript. Important where it
 * replaces the viewport's own utility, which `cn` can't drop: its `contain`
 * would trap the rail's popovers, the docked composer is laid out for
 * gutters on both edges, and its scroll-driven bottom fade masks the
 * scrollbar too: following a streaming turn nudges the scroll position off
 * and back onto the end every frame, so the fade (and the thumb under it)
 * flickered. The dock's glass already covers the transcript's bottom edge.
 */
export const TRANSCRIPT_VIEWPORT_CLASS = cn(
	"relative flex size-auto flex-1 flex-col items-center overflow-x-hidden overflow-y-auto contain-none! [overflow-anchor:none]",
	"[scrollbar-gutter:stable_both-edges]! mask-none! animate-none!",
);
