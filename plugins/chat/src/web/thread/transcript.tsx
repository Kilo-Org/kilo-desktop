import {
	memo,
	useLayoutEffect,
	useRef,
	useState,
	type FC,
	type ReactNode,
	type RefObject,
} from "react";

import { useFindScopeOpen } from "@kilo-desktop/ui/components/find-bar";
import {
	MessageScrollerContent,
	MessageScrollerItem,
	MessageScrollerProvider,
} from "@kilo-desktop/ui/components/message-scroller";
import { cn } from "@kilo-desktop/ui/lib/utils";

import type { PlanThreadProjection } from "../plan/plan-projection";
import {
	isPlanReadyAt,
	usePlanHiddenCallIds,
	usePlanProjectionOf,
} from "../plan/use-plan-thread-projection";
import { useChatSessionId } from "../runtime/store/chat-session";
import { useChatStore, useSessionSlice } from "../runtime/store/hooks";
import type { ChatSession } from "../runtime/store/types";
import { useSubagentActivity } from "../subagents/SubagentActivityContext";
import { buildTimelineRows, type TimelineRow } from "../timeline/timeline-rows";
import { buildTranscriptItems, type TranscriptItem } from "../timeline/transcript-items";
import { DisclosureMemoryProvider } from "../tools/activity-disclosure";
import { isStandaloneToolIn, useToolRenderers, type ToolRendering } from "../tools/tool-renderers";
import { OlderHistoryStatus } from "./older-history-status";
import { LiveTurnsProvider, TranscriptRow, UnansweredTurnError } from "./timeline-row";
import type { TurnScope } from "./transcript-hooks";
import { TranscriptViewportContext, type TranscriptViewport } from "./transcript-viewport";

/*
 * The transcript: the shown chat's timeline rows from the window's
 * `ChatStore`, in shadcn's `MessageScroller` as its docs set it up. Every
 * turn is one `MessageScrollerItem` (its `messageId` is the turn id) that
 * is a direct child of the content, and a turn opened by a prompt is a
 * `scrollAnchor`. With `autoScroll` enabled, a new turn settles near the
 * top with a peek of the one before, holds while its reply fills the
 * viewport, and then hands off to follow-output at the live edge until the
 * reader scrolls away; a saved chat reopens at its last prompt, older
 * history shows above without moving the reader, and jumps go to a turn by
 * id. Rows keep their identity while they show the same thing, so a
 * streamed token re-renders one row. Every turn is a real item (no
 * virtualization: it would hide them from the scroller); older turns are
 * built as the reader nears them (`useBuiltTurns`).
 */

const NO_GROUPS: readonly TranscriptGroup[] = [];

/** One `MessageScrollerItem`: a turn's items, or a marker between turns. */
interface TranscriptGroup {
	/** The item's `messageId`: the turn id, or a marker's own key. */
	readonly id: string;
	readonly turnId: string;
	/** A prompt opens it, so it starts a new exchange. */
	readonly anchor: boolean;
	readonly items: readonly TranscriptItem[];
}

interface TranscriptModel {
	readonly groups: readonly TranscriptGroup[];
	readonly scopes: ReadonlyMap<string, TurnScope>;
	readonly firstTurnId: string | undefined;
}

const isTurnRow = (row: TimelineRow) => row.type !== "Compaction" && row.type !== "TurnDivider";
const isTurnItem = (item: TranscriptItem) =>
	item.type !== "Compaction" && item.type !== "TurnDivider";

const EMPTY_MODEL: TranscriptModel = {
	groups: NO_GROUPS,
	scopes: new Map(),
	firstTurnId: undefined,
};

interface ModelInput {
	readonly session: ChatSession | null;
	readonly hiddenPlanCallIds: ReadonlySet<string>;
	readonly plans: PlanThreadProjection;
	readonly renderers: ReadonlyMap<string, ToolRendering>;
	readonly hasActiveSubagents: boolean;
}

const sameItems = (a: readonly TranscriptItem[], b: readonly TranscriptItem[]) =>
	a.length === b.length && a.every((item, index) => item === b[index]);

/** Splits items into scroller items, reusing a previous group while it holds the same items. */
function groupItems(
	items: readonly TranscriptItem[],
	previous: ReadonlyMap<string, TranscriptGroup>,
): readonly TranscriptGroup[] {
	const groups: TranscriptGroup[] = [];
	let index = 0;
	while (index < items.length) {
		const first = items[index]!;
		const slice: TranscriptItem[] = [first];
		index += 1;
		if (isTurnItem(first)) {
			while (
				index < items.length &&
				isTurnItem(items[index]!) &&
				items[index]!.turnId === first.turnId
			) {
				slice.push(items[index]!);
				index += 1;
			}
			// Keep the inter-turn divider at the end of the turn before it instead of
			// spawning a separate scroller item: the next turn still aligns on its prompt.
			if (index < items.length && items[index]!.type === "TurnDivider") {
				slice.push(items[index]!);
				index += 1;
			}
		}
		const id = isTurnItem(first) ? first.turnId : first.key;
		const anchor = first.type === "UserMessage";
		const before = previous.get(id);
		groups.push(
			before && before.anchor === anchor && sameItems(before.items, slice)
				? before
				: { id, turnId: first.turnId, anchor, items: slice },
		);
	}
	return groups;
}

/** Whether two sessions render the exact same visible slice and runtime state. */
function sameShownSession(left: ChatSession | null, right: ChatSession | null): boolean {
	if (left === right) return true;
	if (!left || !right) return false;
	if (
		left.status.running !== right.status.running ||
		left.outbox !== right.outbox ||
		left.interactions !== right.interactions ||
		left.info?.revert?.messageID !== right.info?.revert?.messageID
	) {
		return false;
	}
	const leftStart = Math.min(left.hiddenCount, left.messages.length);
	const rightStart = Math.min(right.hiddenCount, right.messages.length);
	const length = left.messages.length - leftStart;
	if (length !== right.messages.length - rightStart) return false;
	for (let offset = 0; offset < length; offset += 1) {
		if (left.messages[leftStart + offset] !== right.messages[rightStart + offset]) return false;
	}
	return true;
}

/** The key of the single `AssistantText` row currently streaming in the live turn, if any. */
function streamingTextKeyOf(
	rows: readonly TimelineRow[],
	session: ChatSession,
	running: boolean,
	latestTurn: string | undefined,
): string | undefined {
	if (!running || !latestTurn) return undefined;
	let lastRow: TimelineRow | undefined;
	for (let index = rows.length - 1; index >= 0; index -= 1) {
		const row = rows[index]!;
		if (row.turnId === latestTurn && isTurnRow(row)) {
			lastRow = row;
			break;
		}
	}
	if (lastRow?.type !== "AssistantText") return undefined;
	const messageIndex = session.messageIndex.get(lastRow.ref.messageID);
	const step = messageIndex === undefined ? undefined : session.messages[messageIndex];
	if (
		step?.type !== "assistant" ||
		step.time.streamed ||
		step.time.completed ||
		lastRow.ref.index !== step.content.length - 1
	) {
		return undefined;
	}
	return lastRow.key;
}

/**
 * Builds a transcript's model from each input, reusing the previous build's
 * rows, items, groups and turn scopes where they show the same thing; one
 * per mounted transcript.
 */
class TranscriptModelBuilder {
	#input: ModelInput | undefined;
	#rows: readonly TimelineRow[] | undefined;
	#items: readonly TranscriptItem[] | undefined;
	#model: TranscriptModel | undefined;

	build(input: ModelInput): TranscriptModel {
		const { session, hiddenPlanCallIds, plans, renderers, hasActiveSubagents } = input;
		if (!session) {
			this.#input = input;
			this.#model = EMPTY_MODEL;
			return EMPTY_MODEL;
		}
		if (
			this.#model &&
			this.#input &&
			sameShownSession(this.#input.session, session) &&
			this.#input.hiddenPlanCallIds === hiddenPlanCallIds &&
			this.#input.plans === plans &&
			this.#input.renderers === renderers &&
			this.#input.hasActiveSubagents === hasActiveSubagents
		) {
			this.#input = input;
			return this.#model;
		}
		this.#input = input;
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
		const activeStreamingTextKey = streamingTextKeyOf(rows, session, running, latestTurn);
		const scopes = new Map<string, TurnScope>();
		for (const item of items) {
			if (scopes.has(item.turnId)) continue;
			const latest = item.turnId === latestTurn;
			const live = running && latest;
			const streamingTextKey = live ? activeStreamingTextKey : undefined;
			const previous = this.#model?.scopes.get(item.turnId);
			scopes.set(
				item.turnId,
				previous &&
					previous.live === live &&
					previous.latest === latest &&
					previous.streamingTextKey === streamingTextKey
					? previous
					: { turnId: item.turnId, live, latest, streamingTextKey },
			);
		}
		const previousGroups = new Map<string, TranscriptGroup>();
		for (const group of this.#model?.groups ?? NO_GROUPS) previousGroups.set(group.id, group);
		this.#model = { groups: groupItems(items, previousGroups), scopes, firstTurnId };
		return this.#model;
	}
}

/** The transcript model for the session, rebuilt on each change while reusing unchanged parts. */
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

/** The viewport element and its height, for the views docked to it. */
function useViewportSize(viewportRef: RefObject<HTMLDivElement | null>): TranscriptViewport {
	const [height, setHeight] = useState(0);
	const [element, setElement] = useState<HTMLDivElement | null>(null);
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
	return { element, height };
}

interface TranscriptProps {
	/** The `MessageScrollerViewport` the caller renders `body` in. */
	viewportRef: RefObject<HTMLDivElement | null>;
	/** For the scroller's content, such as padding the docked composer covers. */
	contentClassName?: string;
	children: (body: ReactNode) => ReactNode;
}

const selectScrollerReady = (session: ChatSession): boolean =>
	session.status.loadState.type === "ready" ||
	session.status.loadState.type === "error" ||
	session.messages.length > 0 ||
	session.outbox.length > 0;

/**
 * How much shows above a settled prompt: the divider (40px with its row
 * spacing), the turn above's action-bar row (46px, its buttons hidden once
 * it isn't the latest turn), its last line of answer (37px) and the
 * transcript's top fade (24px), so that line shows clear of the fade.
 */
const TURN_PEEK = 148;

/**
 * The shown chat's transcript inside `viewportRef`'s scroller: `children`
 * place `body` in a `MessageScrollerViewport` within a `MessageScroller`.
 */
export const Transcript: FC<TranscriptProps> = (props) => {
	const store = useChatStore();
	const sessionId = useChatSessionId();
	const loaded = useSessionSlice(sessionId, selectScrollerReady, false);
	const sessionReady = !store || sessionId === undefined || loaded;

	if (!sessionReady) {
		return <div className="min-h-0 flex-1" aria-hidden />;
	}

	return (
		// `autoScroll` composes with turn anchoring: a new turn settles near the
		// top with a peek of the turn before, holds while its reply fills the
		// viewport, and hands off to follow-output once it reaches the live edge.
		// The default 64px peek showed only the divider and the turn above's
		// hidden action bar: blank space (see `TURN_PEEK`).
		<MessageScrollerProvider
			autoScroll
			defaultScrollPosition="last-anchor"
			scrollPreviousItemPeek={TURN_PEEK}
		>
			<TranscriptBody {...props} />
		</MessageScrollerProvider>
	);
};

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

/** Fallback viewport height before `ResizeObserver` reports the viewport's clientHeight. */
const INITIAL_VIEWPORT_HEIGHT = 960;

/** Conservative pixel floor for rendered markdown/plain text so short turns still fill the viewport. */
function estimateTextHeight(text: string): number {
	if (!text) return 0;
	let lines = 0;
	for (const line of text.split("\n")) {
		lines += line.length === 0 ? 0.5 : Math.ceil(line.length / 80);
	}
	return Math.max(0, lines - 1) * 20;
}

/** Conservative height estimate for one item when deciding how many trailing turns fill the viewport. */
function estimateItemHeight(item: TranscriptItem, session: ChatSession | null): number {
	switch (item.type) {
		case "TurnDivider":
			return 32;
		case "TurnEnd":
			return 36;
		case "TurnWorkFold":
		case "TurnWorking":
			return 32;
		case "UserMessage": {
			const index = session?.messageIndex.get(item.messageID);
			const message = index === undefined ? undefined : session?.messages[index];
			const text = message?.type === "user" ? message.text : "";
			return 44 + estimateTextHeight(text);
		}
		case "AssistantText": {
			const index = session?.messageIndex.get(item.ref.messageID);
			const message = index === undefined ? undefined : session?.messages[index];
			const part = message?.type === "assistant" ? message.content[item.ref.index] : undefined;
			const text = part?.type === "text" ? part.text : "";
			return 24 + estimateTextHeight(text);
		}
		default:
			return 64;
	}
}

/**
 * Where the turns the scroller measures start: at least the last prompt's turn,
 * everything after it, the divider above it, and the turn above that (whose end
 * shows in the peek) — plus enough trailing turns to cover the opening viewport
 * when the newest turns are short. Building those upfront keeps the initial
 * frame free of blank `content-visibility: auto` placeholders without over-building
 * turns when the last two already fill the viewport.
 */
function measuredFrom(
	groups: readonly TranscriptGroup[],
	viewportHeight: number,
	session: ChatSession | null,
): number {
	if (groups.length === 0) return 0;
	const lastAnchor = groups.findLastIndex((group) => group.anchor);
	const at = lastAnchor < 0 ? groups.length - 1 : lastAnchor;
	const above = at > 0 && !isTurnItem(groups[at - 1]!.items[0]!) ? 2 : 1;
	const floor = Math.max(0, at - above);
	const target =
		viewportHeight > 0
			? viewportHeight
			: typeof window !== "undefined" && window.innerHeight > 0
				? window.innerHeight
				: INITIAL_VIEWPORT_HEIGHT;
	let covered = 0;
	let start = groups.length;
	for (let index = groups.length - 1; index >= 0 && covered < target; index -= 1) {
		start = index;
		for (const item of groups[index]!.items) {
			covered += estimateItemHeight(item, session);
		}
	}
	return Math.min(floor, start);
}

/** A row's height before its turn is built: the old virtualizer's estimate. */
const ESTIMATED_ROW_HEIGHT = 96;

/** How far past the viewport, above and below, a turn is built ahead of the reader. */
const BUILD_MARGIN = "100% 0px";

const NO_BUILT: ReadonlySet<string> = new Set();

/**
 * The older turns built so far in the shown chat. A turn before
 * `measuredFrom` mounts as an empty item of its estimated height, and is
 * built once it comes within `BUILD_MARGIN` of the viewport, then stays
 * built. Opening a long chat or showing its whole history then mounts only
 * what is near the reader; a turn's estimate turns into its real height as
 * it is built, ahead of the reader, and the browser's scroll anchoring
 * holds the view while one above it grows. One observer serves every turn.
 */
function useBuiltTurns(sessionId: string | undefined, viewport: HTMLDivElement | null) {
	const [built, setBuilt] = useState<{ session: string | undefined; ids: ReadonlySet<string> }>({
		session: sessionId,
		ids: NO_BUILT,
	});
	const addBuilt = (near: readonly string[]) =>
		setBuilt((previous) => {
			if (near.every((id) => previous.ids.has(id))) return previous;
			return {
				session: previous.session,
				ids: new Set([...previous.ids, ...near]),
			};
		});
	const [observer] = useState(() => new NearViewportObserver(addBuilt));
	useLayoutEffect(() => (viewport ? observer.attach(viewport) : undefined), [observer, viewport]);
	if (built.session !== sessionId) setBuilt({ session: sessionId, ids: NO_BUILT });
	const ids = built.session === sessionId ? built.ids : NO_BUILT;
	// Without an observer (tests without one) nothing waits to be built.
	const everything = typeof IntersectionObserver === "undefined";
	const buildTurns = (near: readonly string[]): boolean => {
		if (everything || near.every((id) => ids.has(id))) return false;
		addBuilt(near);
		return true;
	};
	return { isBuilt: (id: string) => everything || ids.has(id), buildTurns, observer };
}

/**
 * Reports items (by `data-message-id`) that come within `BUILD_MARGIN` of
 * the viewport, once each. Items register before the viewport is known and
 * are observed once it is attached.
 */
class NearViewportObserver {
	readonly #onNear: (ids: readonly string[]) => void;
	readonly #elements = new Set<Element>();
	#observer: IntersectionObserver | null = null;

	constructor(onNear: (ids: readonly string[]) => void) {
		this.#onNear = onNear;
	}

	attach(root: HTMLElement): () => void {
		if (typeof IntersectionObserver === "undefined") return () => undefined;
		const observer = new IntersectionObserver(
			(entries) => {
				const near: string[] = [];
				for (const entry of entries) {
					const id = (entry.target as HTMLElement).dataset["messageId"];
					if (!entry.isIntersecting || id === undefined) continue;
					near.push(id);
					this.unobserve(entry.target);
				}
				if (near.length > 0) this.#onNear(near);
			},
			{ root, rootMargin: BUILD_MARGIN },
		);
		this.#observer = observer;
		for (const element of this.#elements) observer.observe(element);
		return () => {
			observer.disconnect();
			if (this.#observer === observer) this.#observer = null;
		};
	}

	observe(element: Element) {
		this.#elements.add(element);
		this.#observer?.observe(element);
	}

	unobserve(element: Element) {
		this.#elements.delete(element);
		this.#observer?.unobserve(element);
	}
}

/**
 * Keeps the scroller's anchor spacer exactly as tall as the current scroll
 * position needs, within the frame its turns resize in. The scroller sizes
 * the spacer below a held turn so its prompt can sit at the top, but fixes
 * it up a frame late (its resize observer waits for an animation frame):
 * when a turn shrinks (a thought folding away), the browser first clamps
 * the scroll position to the shorter content, and that frame paints the
 * held turn pushed down with the one above in view. This observer runs
 * before paint, grows the spacer back and restores the position, so the
 * scroller's own fix-up finds nothing to change. A layout forced earlier in
 * the frame reports the clamp as a scroll event first, which is restored
 * the same way. It restores only while the scroller holds the latest
 * prompt: from each new prompt until the reader scrolls (wheel, touch,
 * keys, a scrollbar press) or presses the jump-to-end button.
 * After that, shorter content just leaves the reader at the new end;
 * restoring would grow a gap below it. It also trims the spacer as turns
 * grow, which the scroller stops doing once the reader scrolls, so no empty
 * room stays below a finished reply. Trimming only removes room below the
 * view, so it never moves it.
 * Turns are observed, not the content, which the spacer itself resizes.
 */
function useSteadySpacer(viewport: HTMLDivElement | null) {
	useLayoutEffect(() => {
		const content = viewport?.querySelector<HTMLElement>('[data-slot="transcript-content"]');
		const spacer = content?.querySelector<HTMLElement>("[data-message-scroller-spacer]");
		if (!viewport || !content || !spacer || typeof ResizeObserver === "undefined") return;
		return keepSpacerSteady(viewport, content, spacer);
	}, [viewport]);
}

/** Runs `useSteadySpacer`'s work on the scroller's elements; returns its cleanup. */
function keepSpacerSteady(
	viewport: HTMLElement,
	content: HTMLElement,
	spacer: HTMLElement,
): () => void {
	let position = viewport.scrollTop;
	// Whether the scroller holds the latest prompt: from a new prompt (or
	// opening at one) until the reader scrolls or jumps to the end.
	let holding = true;
	/**
	 * The browser pulled the position up because a held turn got shorter.
	 * Once the spacer is hidden (`0px`), `autoScroll` has handed off to
	 * following the live edge, so shrinking content should stay pinned to the
	 * bottom rather than growing an empty spacer below it.
	 */
	const wasClamped = () =>
		holding &&
		!spacer.hidden &&
		viewport.scrollTop < position - 1 &&
		viewport.scrollTop >= viewport.scrollHeight - viewport.clientHeight - 1;
	const setSpacer = (height: number) => {
		spacer.style.height = `${height}px`;
		spacer.hidden = height === 0;
		if (height === 0) spacer.style.marginTop = "";
	};
	const steady = () => {
		const current = spacer.hidden ? 0 : spacer.offsetHeight;
		const clamped = wasClamped();
		const target = clamped ? position : viewport.scrollTop;
		const needed = Math.max(
			0,
			Math.ceil(target + viewport.clientHeight - (viewport.scrollHeight - current)),
		);
		// Grown only to restore a clamped held turn. Otherwise only trimmed: the
		// scroll position can read a fraction past the end (fractional device
		// pixels), so growing to "needed" added a pixel at every scroll end and
		// ratcheted the view up, a growing gap below it.
		if (clamped ? needed > current : needed < current) setSpacer(needed);
		if (clamped) viewport.scrollTop = target;
		position = viewport.scrollTop;
	};
	const onScroll = () => {
		// A layout forced before this frame's resize observers clamps the
		// position and reports it here first: restore it before paint.
		if (wasClamped()) {
			steady();
			return;
		}
		position = viewport.scrollTop;
	};
	const resized = new ResizeObserver(steady);
	const observeTurns = () => {
		for (const child of content.children) if (child !== spacer) resized.observe(child);
	};
	observeTurns();
	const added = new MutationObserver((records) => {
		observeTurns();
		const prompted = records.some((record) =>
			[...record.addedNodes].some(
				(node) => node instanceof HTMLElement && node.dataset["scrollAnchor"] === "true",
			),
		);
		if (prompted) holding = true;
	});
	added.observe(content, { childList: true });
	const onIntent = () => {
		holding = false;
	};
	/**
	 * A press on the viewport itself is its scrollbar (or bare gutter). The
	 * scroller lets go of a held turn only on wheel, touch or keys, so a
	 * scrollbar drag left it holding: the next resize scrolled back to the
	 * prompt and regrew the spacer. A wheel event with no delta is its own
	 * signal that the reader took over, and scrolls nothing.
	 */
	const onScrollbarPress = (event: PointerEvent) => {
		if (event.target !== viewport) return;
		holding = false;
		viewport.dispatchEvent(new WheelEvent("wheel", { bubbles: true }));
	};
	/** A press on this transcript's jump button (it may be portaled out of the scroller). */
	const onPress = (event: PointerEvent) => {
		// The scroller button's own attributes: a wrapper (a tooltip trigger) may replace its data-slot.
		const button = (event.target as Element | null)?.closest('[data-direction="end"][data-active]');
		if (!button) return;
		const mine =
			viewport.parentElement?.contains(button) ||
			button.closest('[data-slot="thread-root"]')?.contains(viewport);
		if (mine) holding = false;
	};
	const listeners = new AbortController();
	const options = { passive: true, signal: listeners.signal };
	viewport.addEventListener("wheel", onIntent, options);
	viewport.addEventListener("touchmove", onIntent, options);
	viewport.addEventListener("keydown", onIntent, options);
	viewport.addEventListener("pointerdown", onScrollbarPress, options);
	viewport.addEventListener("scroll", onScroll, options);
	document.addEventListener("pointerdown", onPress, { capture: true, signal: listeners.signal });
	return () => {
		listeners.abort();
		resized.disconnect();
		added.disconnect();
	};
}

/** How long the scrollbar stays visible after manual scroll input stops (matches macOS overlay fade). */
const USER_SCROLL_IDLE_MS = 1_000;
const SCROLLBAR_HIT_ZONE_PX = 16;
const SCROLL_KEYS = new Set(["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "]);

/**
 * Reveals the transcript's scrollbar only while the reader is manually
 * scrolling (wheel, touch, scroll keys) or hovering/dragging the scrollbar
 * edge. Programmatic spacer/scroll adjustments during streaming leave
 * `data-user-scrolling` unset so the scrollbar stays transparent instead of
 * flashing as tokens expand the transcript.
 */
function useUserScrollingScrollbar(viewport: HTMLDivElement | null) {
	useLayoutEffect(() => {
		if (!viewport) return;
		let hideTimer: ReturnType<typeof setTimeout> | undefined;
		let dragging = false;
		let overEdge = false;
		const clearTimer = () => {
			if (hideTimer !== undefined) {
				clearTimeout(hideTimer);
				hideTimer = undefined;
			}
		};
		const show = () => {
			viewport.dataset["userScrolling"] = "true";
		};
		const scheduleHide = () => {
			clearTimer();
			if (dragging || overEdge) return;
			hideTimer = setTimeout(() => {
				hideTimer = undefined;
				if (!dragging && !overEdge) delete viewport.dataset["userScrolling"];
			}, USER_SCROLL_IDLE_MS);
		};
		const markScrolling = () => {
			show();
			scheduleHide();
		};
		const isOverScrollbarEdge = (event: PointerEvent) => {
			const rect = viewport.getBoundingClientRect();
			const gutter = Math.max(SCROLLBAR_HIT_ZONE_PX, viewport.offsetWidth - viewport.clientWidth);
			return event.clientX >= rect.right - gutter && event.clientX <= rect.right;
		};
		const onWheel = (event: WheelEvent) => {
			if (event.deltaY === 0 && event.deltaX === 0) return;
			markScrolling();
		};
		const onKeyDown = (event: KeyboardEvent) => {
			if (!SCROLL_KEYS.has(event.key)) return;
			const target = event.target as HTMLElement | null;
			if (
				target &&
				target !== viewport &&
				(target.isContentEditable ||
					target.tagName === "INPUT" ||
					target.tagName === "TEXTAREA" ||
					target.tagName === "SELECT")
			) {
				return;
			}
			markScrolling();
		};
		const onPointerMove = (event: PointerEvent) => {
			const edge = isOverScrollbarEdge(event);
			if (edge === overEdge) return;
			overEdge = edge;
			if (overEdge) {
				clearTimer();
				show();
			} else {
				scheduleHide();
			}
		};
		const onPointerLeave = () => {
			if (!overEdge) return;
			overEdge = false;
			scheduleHide();
		};
		const onPointerDown = (event: PointerEvent) => {
			if (event.target !== viewport && !isOverScrollbarEdge(event)) return;
			dragging = true;
			clearTimer();
			show();
		};
		const onPointerEnd = () => {
			if (!dragging) return;
			dragging = false;
			scheduleHide();
		};
		const listeners = new AbortController();
		const options = { passive: true, signal: listeners.signal };
		viewport.addEventListener("wheel", onWheel, options);
		viewport.addEventListener("touchmove", markScrolling, options);
		viewport.addEventListener("keydown", onKeyDown, options);
		viewport.addEventListener("pointermove", onPointerMove, options);
		viewport.addEventListener("pointerleave", onPointerLeave, options);
		viewport.addEventListener("pointerdown", onPointerDown, options);
		window.addEventListener("pointerup", onPointerEnd, options);
		window.addEventListener("pointercancel", onPointerEnd, options);
		return () => {
			clearTimer();
			listeners.abort();
			delete viewport.dataset["userScrolling"];
		};
	}, [viewport]);
}

/** One scroller item: a turn's rows under its scope, or a marker between turns. */
const TranscriptTurn = memo(function TranscriptTurn({
	group,
	scope,
	first,
	measured: measuredNow,
	built: builtNow,
	observer,
}: {
	group: TranscriptGroup;
	scope: TurnScope;
	first: boolean;
	/** Laid out even off screen (see `measuredFrom`). */
	measured: boolean;
	/** Its rows are mounted (see `useBuiltTurns`). */
	built: boolean;
	/** Reports when an unbuilt turn nears the viewport. */
	observer: NearViewportObserver;
}) {
	// Once built or laid out, a turn stays so: a new prompt moves the measured
	// boundary past the turns above it, and tearing those down to placeholders
	// (or to an estimated size) flashes them while the scroller anchors the new one.
	const [stayBuilt, setStayBuilt] = useState(builtNow);
	const [stayMeasured, setStayMeasured] = useState(measuredNow);
	if (builtNow && !stayBuilt) setStayBuilt(true);
	if (measuredNow && !stayMeasured) setStayMeasured(true);
	const built = builtNow || stayBuilt;
	const measured = measuredNow || stayMeasured;
	const ref = useRef<HTMLDivElement>(null);
	useLayoutEffect(() => {
		const element = ref.current;
		if (built || !element) return;
		observer.observe(element);
		return () => observer.unobserve(element);
	}, [built, observer]);
	const estimate = group.items.length * ESTIMATED_ROW_HEIGHT;
	return (
		<MessageScrollerItem
			ref={ref}
			messageId={group.id}
			scrollAnchor={group.anchor}
			className={measured ? "[content-visibility:visible]" : undefined}
			// An older turn not painted yet measures as its estimate, built or not.
			style={
				measured
					? undefined
					: {
							containIntrinsicSize: `auto ${estimate}px`,
							minHeight: built ? undefined : estimate,
						}
			}
		>
			{built
				? group.items.map((item) => (
						<div key={item.key} className={rowSpacing(item)}>
							<TranscriptRow item={item} scope={scope} first={first} />
						</div>
					))
				: null}
		</MessageScrollerItem>
	);
});

const TranscriptBody: FC<TranscriptProps> = ({ viewportRef, contentClassName, children }) => {
	const store = useChatStore();
	const sessionId = useChatSessionId();
	const { groups, scopes, firstTurnId } = useTranscriptModel(sessionId);
	const finding = useFindScopeOpen();
	const viewport = useViewportSize(viewportRef);
	const live = [...scopes.values()].some((scope) => scope.live);
	const session = store && sessionId !== undefined ? (store.getSession(sessionId) ?? null) : null;
	const measured = measuredFrom(groups, viewport.height, session);
	const { isBuilt, buildTurns, observer } = useBuiltTurns(sessionId, viewport.element);
	useSteadySpacer(viewport.element);
	useUserScrollingScrollbar(viewport.element);

	// Older history sits above the content, not in it: every child of the
	// content is a turn the scroller measures, anchors and keeps in place.
	const body = (
		<>
			<OlderHistoryStatus showAll={finding} />
			<MessageScrollerContent
				data-slot="transcript-content"
				className={cn("h-auto min-h-0 gap-0", contentClassName)}
				aria-busy={live || undefined}
			>
				{groups.map((group, index) => (
					<TranscriptTurn
						key={group.id}
						group={group}
						scope={scopes.get(group.turnId)!}
						first={group.turnId === firstTurnId}
						measured={index >= measured}
						// While the find bar searches, every turn is built so find sees them all.
						built={index >= measured || finding || isBuilt(group.id)}
						observer={observer}
					/>
				))}
			</MessageScrollerContent>
			<UnansweredTurnError />
		</>
	);

	const viewportContext: TranscriptViewport = {
		element: viewport.element,
		height: viewport.height,
		buildTurns,
	};

	return (
		<TranscriptViewportContext.Provider value={viewportContext}>
			<DisclosureMemoryProvider>
				<LiveTurnsProvider>{children(body)}</LiveTurnsProvider>
			</DisclosureMemoryProvider>
		</TranscriptViewportContext.Provider>
	);
};

/**
 * For a `MessageScrollerViewport` holding a transcript. Important where it
 * replaces the viewport's own utility, which `cn` can't drop: its `contain`
 * would trap the rail's popovers, the docked composer is laid out for
 * gutters on both edges, and the dock's glass already covers the
 * transcript's bottom edge, so the scroll-driven bottom fade only masked
 * the scrollbar under it.
 */
export const TRANSCRIPT_VIEWPORT_CLASS = cn(
	"relative flex size-auto flex-1 flex-col items-center overflow-x-hidden overflow-y-auto contain-none!",
	"[scrollbar-gutter:stable_both-edges]! mask-none! animate-none!",
	"[scrollbar-color:transparent_transparent] data-user-scrolling:[scrollbar-color:var(--app-scrollbar-thumb)_transparent]",
	"outline-none focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset",
);
