import { useEffect, useEffectEvent, useRef, useState } from "react";

import {
	useMessageScroller,
	useMessageScrollerScrollable,
	useMessageScrollerVisibility,
} from "@kilo-desktop/ui/components/message-scroller";
import { useStableValue } from "@kilo-desktop/ui/hooks/use-stable";
import { cn } from "@kilo-desktop/ui/lib/utils";

import {
	useChatStore,
	useOlderHistory,
	useRevertBoundary,
	useSessionMessages,
} from "../runtime/store/hooks";
import { useChatSessionId } from "../runtime/store/chat-session";
import { useTranscriptViewport } from "./transcript-viewport";
import { ConversationMap, type ConversationMapEntry } from "./conversation-map";
import { storedTurnEntries, storedTurnOwners } from "../timeline/conversation-map-turns";
import { shownMessages } from "../timeline/timeline-rows";

const NO_IDS: readonly string[] = [];

const sameIds = (a: readonly string[], b: readonly string[]): boolean =>
	a.length === b.length && a.every((id, i) => id === b[i]);

/**
 * The turn being read and the turns in view, from the scroller's visibility
 * (its items are turns, keyed by turn id). The scroller's current anchor is
 * the last prompt at or above its reading line; the final screenful's turns
 * can never reach that line, so at the end the last turn in view is the one
 * being read.
 */
function useTurnsInView(owners: ReadonlyMap<string, string>) {
	const { currentAnchorId, visibleMessageIds } = useMessageScrollerVisibility();
	const atEnd = !useMessageScrollerScrollable().end;
	const turns = new Set<string>();
	for (const id of visibleMessageIds) {
		const turn = owners.get(id);
		if (turn !== undefined) turns.add(turn);
	}
	const visibleIds = useStableValue(turns.size > 0 ? [...turns] : NO_IDS, sameIds);
	const anchored = currentAnchorId === null ? undefined : owners.get(currentAnchorId);
	const activeId =
		(atEnd ? visibleIds.at(-1) : (anchored ?? visibleIds[0])) ?? owners.values().next().value;
	return { activeId, visibleIds };
}

type Gutter = { left: number; right: number };

const NO_GUTTER: Gutter = { left: 0, right: 0 };

/**
 * The space the viewport reserves for its scrollbar. It depends on the OS
 * scrollbar mode — about 11px for classic scrollbars, 0 for macOS overlay
 * scrollbars — so it is measured rather than assumed.
 */
const gutterOf = (viewport: HTMLElement): Gutter => {
	const style = getComputedStyle(viewport);
	const borders =
		(parseFloat(style.borderLeftWidth) || 0) + (parseFloat(style.borderRightWidth) || 0);
	const total = Math.max(0, viewport.offsetWidth - viewport.clientWidth - borders);
	const left = style.scrollbarGutter.includes("both-edges") ? total / 2 : 0;
	return { left, right: total - left };
};

const sameEntries = (
	previous: readonly ConversationMapEntry[],
	next: readonly ConversationMapEntry[],
) => previous.length === next.length && previous.every((entry, index) => entry === next[index]);

/**
 * The conversation map docked to the thread viewport's edge: one tick per user
 * turn of the whole loaded history, from the second turn on, that marks the
 * turn being read and those in view and scrolls to a turn when clicked.
 * Every turn is described from the session's stored messages, including
 * those the transcript doesn't show yet (older ones the store read in the
 * background); clicking one of those shows the history down to it first.
 * Hidden in panes too narrow to leave room beside the message column.
 */
export function ConversationMapRail({
	side = "left",
	className,
}: {
	side?: "left" | "right";
	className?: string;
}) {
	const transcript = useTranscriptViewport();
	const viewport = transcript.element;
	const viewportHeight = transcript.height;
	const [gutter, setGutter] = useState<Gutter>(NO_GUTTER);

	const sessionId = useChatSessionId();
	const store = useChatStore();
	const messages = shownMessages({
		messages: useSessionMessages(sessionId),
		revertBoundary: useRevertBoundary(sessionId),
	});
	const entries = useStableValue(storedTurnEntries(messages), sameEntries);
	// What the transcript renders changes with the turns and with how many
	// stay hidden; the map's entries cover the hidden ones too.
	const shownKey = `${useOlderHistory(sessionId).hidden} ${entries.map((entry) => entry.id).join(" ")}`;
	const { activeId, visibleIds } = useTurnsInView(storedTurnOwners(messages));
	const scroller = useMessageScroller();

	// Switching between overlay and classic scrollbars resizes the content box,
	// so the observer also catches a gutter that appears or disappears.
	useEffect(() => {
		if (!viewport) return undefined;
		const update = () =>
			setGutter((previous) => {
				const next = gutterOf(viewport);
				return next.left === previous.left && next.right === previous.right ? previous : next;
			});
		update();
		const observer = new ResizeObserver(update);
		observer.observe(viewport);
		return () => observer.disconnect();
	}, [viewport]);

	/** Scrolls to turn `id`; false when the transcript doesn't render it (yet). */
	const scrollToMessage = (id: string, behavior: ScrollBehavior = "smooth") =>
		scroller.scrollToMessage(id, { align: "start", behavior });

	// A turn not shown or built yet is revealed/built first, then scrolled to
	// in `useEffect` (after React commits and the scroller's MutationObserver
	// prepend restore runs, and before the next frame's scroll + intersection
	// observers so prepend-anchor state updates before older history loads).
	const [pendingScroll, setPendingScroll] = useState<{ id: string; nonce: number } | undefined>(
		undefined,
	);
	const pendingScrollRef = useRef<string | undefined>(undefined);
	const scrollToRevealed = useEffectEvent((_shownKey: string, _nonce: number | undefined) => {
		const id = pendingScrollRef.current;
		if (!id) return;
		if (scrollToMessage(id, "instant")) {
			pendingScrollRef.current = undefined;
		}
	});
	useEffect(() => scrollToRevealed(shownKey, pendingScroll?.nonce), [shownKey, pendingScroll]);

	const select = (id: string) => {
		// Pre-build the landing turn and its immediate neighbors so the jump lands
		// on rendered content in one pass instead of waiting for IntersectionObserver.
		const at = entries.findIndex((entry) => entry.id === id);
		const around =
			at >= 0
				? [entries[at - 1]?.id, id, entries[at + 1]?.id].filter(
						(turnId): turnId is string => turnId !== undefined,
					)
				: [id];
		const needsBuild = transcript.buildTurns?.(around) ?? false;
		if (!needsBuild && scrollToMessage(id)) return;
		pendingScrollRef.current = id;
		setPendingScroll((previous) => ({ id, nonce: (previous?.nonce ?? 0) + 1 }));
		if (sessionId && store) store.reveal(sessionId, id);
	};

	if (entries.length < 2) return null;

	return (
		<div
			data-slot="conversation-map-rail"
			className={cn(
				"pointer-events-none sticky top-0 z-10 hidden h-0 @min-[54rem]:block",
				className,
			)}
			// Spans the scrollbar gutters so the ticks sit a fixed distance from the
			// pane edge whatever the OS scrollbar mode.
			style={{
				marginLeft: -gutter.left,
				marginRight: -gutter.right,
				width: `calc(100% + ${gutter.left + gutter.right}px)`,
			}}
		>
			<div
				className={cn(
					"pointer-events-auto absolute top-0 px-2 py-10",
					side === "right" ? "right-0" : "left-0",
				)}
				style={{ height: viewportHeight }}
			>
				<ConversationMap
					entries={entries}
					activeId={activeId}
					visibleIds={visibleIds}
					onSelect={select}
					side={side === "right" ? "left" : "right"}
				/>
			</div>
		</div>
	);
}
