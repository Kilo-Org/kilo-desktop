import { useThreadViewport } from "@assistant-ui/react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { useLatestRef } from "@kilo-desktop/ui/hooks/use-latest-ref";
import { useStableValue } from "@kilo-desktop/ui/hooks/use-stable";
import { cn } from "@kilo-desktop/ui/lib/utils";

import {
	useChatStore,
	useOlderHistory,
	useRevertBoundary,
	useSessionMessages,
} from "../runtime/store/hooks";
import { useThreadSessionId } from "../runtime/use-optional-opencode-runtime-extras";
import { ConversationMap, type ConversationMapEntry } from "./conversation-map";
import { storedTurnEntries, storedTurnOwners } from "../timeline/conversation-map-turns";
import { shownMessages } from "../timeline/timeline-rows";

/**
 * A message scrolled to the top of the viewport lands a fraction of a pixel
 * below it, which would otherwise hand the active tick to the turn before.
 */
const TOP_TOLERANCE = 1;

const sameIds = (a: readonly string[], b: readonly string[]): boolean =>
	a.length === b.length && a.every((id, i) => id === b[i]);

/**
 * The line a message has to cross to count as the one being read. It sits at
 * the top of the viewport for most of a thread, then slides to the bottom
 * across the final screenful: a message that starts within one viewport height
 * of the end can never reach the top, so a fixed line leaves the last screen's
 * worth of ticks permanently unreachable.
 */
const readingLine = (viewport: HTMLElement) => {
	const rect = viewport.getBoundingClientRect();
	const height = viewport.clientHeight;
	if (height <= 0) return rect.top + TOP_TOLERANCE;

	const remaining = viewport.scrollHeight - height - viewport.scrollTop;
	const descent = Math.min(1, Math.max(0, (height - remaining) / height));
	return rect.top + rect.height * descent + TOP_TOLERANCE;
};

type Gutter = { left: number; right: number };

const NO_GUTTER: Gutter = { left: 0, right: 0 };

/**
 * The space the viewport reserves for its scrollbar. It depends on the OS
 * scrollbar mode — about 11px for classic scrollbars, 0 for macOS overlay
 * scrollbars — so it is measured rather than assumed.
 */
const gutterOf = (viewport: HTMLElement): Gutter => {
	const style = getComputedStyle(viewport);
	const borders = parseFloat(style.borderLeftWidth) + parseFloat(style.borderRightWidth);
	const total = Math.max(0, viewport.offsetWidth - viewport.clientWidth - borders);
	const left = style.scrollbarGutter.includes("both-edges") ? total / 2 : 0;
	return { left, right: total - left };
};

const offsetOf = (element: HTMLElement, viewport: HTMLElement) =>
	element.getBoundingClientRect().top - viewport.getBoundingClientRect().top;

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
	const viewport = useThreadViewport((s) => s.element.viewport);
	const viewportHeight = useThreadViewport((s) => s.height.viewport);
	const [activeId, setActiveId] = useState<string | undefined>(undefined);
	const [visibleIds, setVisibleIds] = useState<readonly string[]>([]);
	const [gutter, setGutter] = useState<Gutter>(NO_GUTTER);
	const scheduleRef = useRef<(() => void) | undefined>(undefined);

	const sessionId = useThreadSessionId();
	const store = useChatStore();
	const messages = shownMessages({
		messages: useSessionMessages(sessionId),
		revertBoundary: useRevertBoundary(sessionId),
	});
	const entries = useStableValue(storedTurnEntries(messages), sameEntries);
	// What the transcript renders changes with the turns and with how many
	// stay hidden; the map's entries cover the hidden ones too.
	const shownKey = `${useOlderHistory(sessionId).hidden} ${entries.map((entry) => entry.id).join(" ")}`;
	const turnOf = storedTurnOwners(messages);
	const turnOfRef = useLatestRef(turnOf);

	useEffect(() => {
		if (!viewport) return undefined;

		let frame = 0;
		const measure = () => {
			frame = 0;
			const owners = turnOfRef.current;
			const view = viewport.getBoundingClientRect();
			const line = readingLine(viewport);

			// One pass yields both facts the rail draws: which turn is being read,
			// and which turns the viewport currently holds.
			// Messages stack in document order, so the first one reaching the
			// viewport is found by bisection: reading every message's box from the
			// top made each scroll frame cost the whole session's layout.
			const elements = viewport.querySelectorAll<HTMLElement>("[data-message-id]");
			const headOf = (element: HTMLElement) => {
				const id = element.dataset["messageId"];
				return id === undefined ? undefined : owners.get(id);
			};
			let low = 0;
			let high = elements.length;
			while (low < high) {
				const middle = (low + high) >> 1;
				if (elements[middle]!.getBoundingClientRect().bottom <= view.top) low = middle + 1;
				else high = middle;
			}
			// The turn being read may have started above the viewport.
			let current = low > 0 ? headOf(elements[low - 1]!) : undefined;
			const onScreen: string[] = [];
			const seen = new Set<string>();
			for (let index = low; index < elements.length; index += 1) {
				const element = elements[index]!;
				const box = element.getBoundingClientRect();
				if (box.top >= view.bottom) break;

				const head = headOf(element);
				if (head === undefined) continue;

				if (box.top <= line) current = head;
				if (!seen.has(head)) {
					seen.add(head);
					onScreen.push(head);
				}
			}

			setActiveId(current ?? owners.values().next().value);
			setVisibleIds((previous) => (sameIds(previous, onScreen) ? previous : onScreen));
		};
		const schedule = () => {
			if (frame) return;
			frame = requestAnimationFrame(measure);
		};

		scheduleRef.current = schedule;
		schedule();
		viewport.addEventListener("scroll", schedule, { passive: true });
		const observer = new ResizeObserver(schedule);
		observer.observe(viewport);

		return () => {
			scheduleRef.current = undefined;
			if (frame) cancelAnimationFrame(frame);
			viewport.removeEventListener("scroll", schedule);
			observer.disconnect();
		};
	}, [viewport, turnOfRef]);

	// New or removed turns move the reading line's turn without a scroll or resize.
	const remeasureTurns = useEffectEvent((_shownKey: string) => scheduleRef.current?.());
	useEffect(() => remeasureTurns(shownKey), [shownKey]);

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

	/** Scrolls to message `id`; false when the transcript doesn't render it (yet). */
	const scrollToMessage = (id: string, behavior: ScrollBehavior = "smooth") => {
		if (!viewport) return false;
		const element = [...viewport.querySelectorAll<HTMLElement>("[data-message-id]")].find(
			(candidate) => candidate.dataset["messageId"] === id,
		);
		if (!element) return false;

		// `scrollIntoView` aligns every scrollable ancestor, which drags the
		// page a thread is embedded in; only this viewport should move.
		viewport.scrollTo({ top: viewport.scrollTop + offsetOf(element, viewport), behavior });
		return true;
	};

	// A turn not shown yet is shown first, and scrolled to once it renders:
	// after two frames, so the viewport's follow-to-bottom (which reacts to the
	// transcript growing) has run, and at once, as a smooth scroll across the
	// newly shown history would mount every message it passes.
	const pendingScrollRef = useRef<string | undefined>(undefined);
	const scrollToRevealed = useEffectEvent((_shownKey: string) => {
		const id = pendingScrollRef.current;
		if (!id) return;
		requestAnimationFrame(() =>
			requestAnimationFrame(() => {
				if (pendingScrollRef.current === id && scrollToMessage(id, "instant")) {
					pendingScrollRef.current = undefined;
				}
			}),
		);
	});
	useEffect(() => scrollToRevealed(shownKey), [shownKey]);

	const select = (id: string) => {
		if (scrollToMessage(id)) return;
		if (!sessionId || !store) return;
		pendingScrollRef.current = id;
		store.reveal(sessionId, id);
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
