import { ArrowDownIcon } from "lucide-react";
import {
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
	useSyncExternalStore,
	type FC,
	type RefObject,
} from "react";
import { createPortal } from "react-dom";

import {
	MessageScroller,
	MessageScrollerButton,
	MessageScrollerViewport,
} from "@kilo-desktop/ui/components/message-scroller";
import { Tooltip, TooltipContent, TooltipTrigger } from "@kilo-desktop/ui/components/tooltip";
import { cn } from "@kilo-desktop/ui/lib/utils";

import { ComposerHeader } from "../checkpoints/composer-header";
import { Composer } from "../composer/composer";
import { ComposerFooter } from "../composer/composer-footer";
import { KiloComposerInteraction } from "../interactions/kilo-composer-interaction";
import { useChatSessionId } from "../runtime/store/chat-session";
import { ConversationMapRail } from "./conversation-map-rail";
import { Transcript, TRANSCRIPT_VIEWPORT_CLASS } from "./transcript";

import "./composer.css";

/** Chat text size in place of the UI one; prose at 1.5x, the WCAG 1.4.8 minimum. */
const CHAT_TYPOGRAPHY_CLASS =
	"[--app-ui-text-size:var(--app-chat-text-size)] [--leading-relaxed:1.5]";

const THREAD_HEIGHT_VAR = "--thread-height";
const COMPOSER_INSET_VAR = "--composer-inset";
const SCROLLBAR_GUTTER_VAR = "--transcript-scrollbar-gutter";
const THREAD_SIDE_PADDING_VAR = "--thread-side-padding";
/** Minimum visual inset from each pane edge to the chat column, regardless of scrollbar mode. */
const THREAD_SIDE_INSET_PX = 16;
/** Minimum padding kept inside the scrollbar gutter so content never touches a classic scrollbar. */
const THREAD_MIN_SIDE_PADDING_PX = 4;

/**
 * Publishes a portal host DOM node to a leaf subscriber without re-rendering
 * `Thread` or `Composer` when the dock mounts.
 */
class PortalTarget {
	#node: HTMLDivElement | null = null;
	readonly #listeners = new Set<() => void>();

	set(node: HTMLDivElement | null): void {
		if (this.#node === node) return;
		this.#node = node;
		for (const listener of this.#listeners) listener();
	}

	readonly subscribe = (listener: () => void) => {
		this.#listeners.add(listener);
		return () => {
			this.#listeners.delete(listener);
		};
	};

	readonly getSnapshot = () => this.#node;
}

/**
 * Publishes `--thread-height` and `--composer-inset` on `thread-root` before
 * sibling `<Transcript>` mounts its `MessageScrollerProvider` layout effects,
 * so the opening scroll already reserves room for the floating composer on
 * the very first commit (no extra render pass).
 */
const ComposerLayoutSync: FC = () => {
	const anchorRef = useRef<HTMLSpanElement>(null);

	useLayoutEffect(() => {
		const root = anchorRef.current?.parentElement;
		if (!root) return;
		const dock = root.querySelector<HTMLElement>('[data-slot="thread-dock-frame"]');
		// Ignore 0px measurements while hidden under `<Activity mode="hidden">` so
		// `--composer-inset` and `--thread-height` stay intact on the frame it unhides.
		const publishHeight = () => {
			if (root.clientHeight > 0) {
				root.style.setProperty(THREAD_HEIGHT_VAR, `${root.clientHeight}px`);
			}
		};
		const publishInset = () => {
			if (dock && dock.offsetHeight > 0) {
				root.style.setProperty(COMPOSER_INSET_VAR, `${dock.offsetHeight}px`);
			}
		};
		publishHeight();
		publishInset();
		if (typeof ResizeObserver === "undefined") return;
		const heightObserver = new ResizeObserver(publishHeight);
		heightObserver.observe(root);
		const insetObserver = dock ? new ResizeObserver(publishInset) : undefined;
		if (dock && insetObserver) insetObserver.observe(dock);
		return () => {
			heightObserver.disconnect();
			insetObserver?.disconnect();
		};
	}, []);

	return <span ref={anchorRef} className="hidden" aria-hidden />;
};

/**
 * Publishes the transcript's scrollbar gutter variables, preserves and
 * synchronously restores `scrollTop` across `display: none` hides (such as
 * `<Activity mode="hidden">` session switches or hidden pane tabs, where the
 * browser resets `scrollTop` to 0), and marks `thread-root` settled after
 * `MessageScroller`'s opening `requestAnimationFrame` state commit, directly
 * in the DOM so none of these trigger a `Thread` re-render.
 */
const ViewportChromeSync: FC<{
	viewportRef: RefObject<HTMLDivElement | null>;
	trackSettled?: boolean;
}> = ({ viewportRef, trackSettled = false }) => {
	const anchorRef = useRef<HTMLSpanElement>(null);
	const savedScrollTopRef = useRef<number | null>(null);

	useLayoutEffect(() => {
		const viewport = viewportRef.current;
		const root = anchorRef.current?.closest<HTMLElement>(
			'[data-slot="thread-root"], [data-qa-id="kilo-readonly-thread"]',
		);
		if (!root || !viewport) return;

		let wasHidden = viewport.clientHeight === 0;
		// When unhiding from `<Activity mode="hidden">`, the browser has already
		// reset `scrollTop` to 0; restore the last visible scroll position before
		// the first paint instead of waiting for `MessageScroller`'s rAF resize.
		if (!wasHidden && savedScrollTopRef.current !== null && viewport.scrollTop === 0) {
			viewport.scrollTop = savedScrollTopRef.current;
		}

		const recordScroll = () => {
			if (viewport.clientHeight > 0 && !wasHidden) {
				savedScrollTopRef.current = viewport.scrollTop;
			}
		};

		const publish = () => {
			if (viewport.clientHeight === 0) {
				wasHidden = true;
				return;
			}
			if (wasHidden) {
				wasHidden = false;
				if (savedScrollTopRef.current !== null && viewport.scrollTop === 0) {
					viewport.scrollTop = savedScrollTopRef.current;
				}
			}
			// Both edges reserve a gutter (scrollbar-gutter: stable both-edges).
			const gutter = (viewport.offsetWidth - viewport.clientWidth) / 2;
			const sidePadding = Math.max(THREAD_MIN_SIDE_PADDING_PX, THREAD_SIDE_INSET_PX - gutter);
			root.style.setProperty(SCROLLBAR_GUTTER_VAR, `${gutter}px`);
			root.style.setProperty(THREAD_SIDE_PADDING_VAR, `${sidePadding}px`);
		};

		publish();
		viewport.addEventListener("scroll", recordScroll, { passive: true });
		if (typeof ResizeObserver === "undefined") {
			return () => viewport.removeEventListener("scroll", recordScroll);
		}
		const observer = new ResizeObserver(publish);
		observer.observe(viewport);
		return () => {
			viewport.removeEventListener("scroll", recordScroll);
			observer.disconnect();
		};
	}, [viewportRef]);

	useEffect(() => {
		if (!trackSettled) return;
		const root = anchorRef.current?.closest<HTMLElement>('[data-slot="thread-root"]');
		if (!root) return;
		let inner = 0;
		const outer = requestAnimationFrame(() => {
			inner = requestAnimationFrame(() => {
				root.dataset["scrollerSettled"] = "true";
			});
		});
		return () => {
			cancelAnimationFrame(outer);
			cancelAnimationFrame(inner);
			delete root.dataset["scrollerSettled"];
		};
	}, [trackSettled]);

	return <span ref={anchorRef} className="hidden" aria-hidden />;
};

const THREAD_COLUMN_WIDTH_CLASS =
	"w-full max-w-[calc(var(--thread-max-width)+2*var(--thread-side-padding,1rem))] px-[var(--thread-side-padding,1rem)]";

/**
 * A session's transcript and composer, for the chat the `ChatSessionProvider`
 * names (none for a draft: its composer is focused until the first message
 * creates the chat). A new chat opens as it will look once it has messages,
 * with the composer docked at the bottom; the launcher is where a session is
 * greeted.
 */
export const Thread: FC = () => {
	const isDraft = useChatSessionId() === undefined;
	const viewportRef = useRef<HTMLDivElement>(null);
	const [scrollButtonTarget] = useState(() => new PortalTarget());

	return (
		<div
			className={cn(
				"bg-pane @container relative flex h-full flex-col",
				CHAT_TYPOGRAPHY_CLASS,
				"[--composer-bg:var(--pane-raised)]",
				// A backdrop root: the composer glass blurs only this opaque pane. Reaching
				// the vibrant (transparent) macOS window behind it made the glass flicker.
				"will-change-[filter]",
			)}
			style={{
				["--thread-max-width" as string]: "48rem",
				["--composer-radius" as string]: "1rem",
				["--composer-padding" as string]: "8px",
			}}
			data-slot="thread-root"
			data-qa-id="kilo-chat-thread"
			data-draft={isDraft || undefined}
		>
			<ComposerLayoutSync />
			<Transcript
				viewportRef={viewportRef}
				// Room past the last turn for the docked composer, which floats over the scroller.
				contentClassName="pb-[calc(4rem+var(--composer-inset,0px))]"
			>
				{(body) => (
					<MessageScroller className="flex-1">
						<MessageScrollerViewport
							ref={viewportRef}
							data-slot="thread-viewport"
							className={TRANSCRIPT_VIEWPORT_CLASS}
						>
							<div
								aria-hidden
								data-slot="thread-top-fade"
								className='from-pane pointer-events-none sticky top-0 z-10 -mb-6 h-6 w-full shrink-0 bg-linear-to-b to-transparent opacity-0 transition-opacity duration-150 [[data-scrollable~="start"]_&]:opacity-100 [[data-slot="thread-root"]:not([data-scroller-settled])_&]:transition-none'
							/>
							{isDraft ? null : <ConversationMapRail />}
							<div
								data-slot="thread-column"
								className={cn("mx-auto flex flex-1 flex-col pt-4", THREAD_COLUMN_WIDTH_CLASS)}
							>
								{body}
							</div>
						</MessageScrollerViewport>
						<ViewportChromeSync viewportRef={viewportRef} trackSettled />
						<ThreadScrollToEndPortal target={scrollButtonTarget} />
					</MessageScroller>
				)}
			</Transcript>
			{/* Rendered outside the scroller so the glass sits over it (a sticky
			    backdrop-filter inside the scroller flickers on macOS while it scrolls)
			    and stays mounted while a cold session's transcript loads. */}
			<div
				data-slot="thread-dock-frame"
				// Clear of the scrollbar gutters, and clipped across so the full-bleed pane fills stop there too.
				className="pointer-events-none absolute inset-x-[var(--transcript-scrollbar-gutter,0px)] bottom-0 z-20 flex justify-center overflow-x-clip"
			>
				<div
					data-slot="thread-dock"
					className={cn(
						"pointer-events-auto relative flex flex-col gap-4 pb-1.5",
						THREAD_COLUMN_WIDTH_CLASS,
					)}
				>
					<div ref={(node) => scrollButtonTarget.set(node)} className="contents" />
					<div className="relative flex w-full flex-col">
						<ComposerDockMask />
						<ComposerHeader />
						<div className="flex flex-col" data-qa-id="kilo-composer-dock">
							<div className="relative flex flex-col gap-3">
								<KiloComposerInteraction fallback={<Composer isDraft={isDraft} />} />
								<ComposerCornerFills />
							</div>
							{/* Padding, not a gap: the transcript scrolls under the dock and showed through. */}
							<div className="bg-pane -mx-4 px-4 pt-1.5">
								<ComposerFooter />
							</div>
						</div>
					</div>
				</div>
			</div>
		</div>
	);
};

// The fill under the dock is exactly the footer's pb-1.5, so it reaches the
// pane's bottom edge without overflowing it.
const ComposerDockMask: FC = () => (
	<div aria-hidden className="bg-pane pointer-events-none absolute -inset-x-4 top-full h-1.5" />
);

// Pane fills the transcript scrolls under: outside the composer's rounded bottom corners, and a
// thin strip behind its bottom edge, where the glass blur repeats its last row of pixels and
// text there streaks through instead of blurring away.
const ComposerCornerFills: FC = () => (
	<>
		<div
			aria-hidden
			className="bg-pane pointer-events-none absolute inset-x-0 bottom-0 -z-10 h-1"
		/>
		<div aria-hidden className="composer-corner-fill composer-corner-fill-bl" />
		<div aria-hidden className="composer-corner-fill composer-corner-fill-br" />
	</>
);

const ThreadScrollToEndPortal: FC<{ target: PortalTarget }> = ({ target }) => {
	const host = useSyncExternalStore(target.subscribe, target.getSnapshot, target.getSnapshot);
	return host ? createPortal(<ThreadScrollToEnd />, host) : null;
};

/** The scroller's jump to the end, docked above the composer. */
const ThreadScrollToEnd: FC = () => (
	<Tooltip>
		<TooltipTrigger
			render={
				<MessageScrollerButton
					size="icon-xs"
					data-qa-id="chat-scroll-to-bottom"
					className='-top-12 z-10 p-4 data-[direction=end]:bottom-auto [[data-slot="thread-root"]:not([data-scroller-settled])_&]:transition-none'
				/>
			}
		>
			<ArrowDownIcon />
			<span className="sr-only">Scroll to bottom</span>
		</TooltipTrigger>
		<TooltipContent side="top">Scroll to bottom</TooltipContent>
	</Tooltip>
);

/** A transcript without a composer (a subagent's), for the chat the `ChatSessionProvider` names. */
export const ReadonlyThread: FC = () => {
	const viewportRef = useRef<HTMLDivElement>(null);

	return (
		<div
			className={cn("bg-pane @container flex h-full min-h-0 flex-col", CHAT_TYPOGRAPHY_CLASS)}
			style={{ ["--thread-max-width" as string]: "48rem" }}
			data-qa-id="kilo-readonly-thread"
		>
			<Transcript viewportRef={viewportRef}>
				{(body) => (
					<MessageScroller className="flex-1">
						<MessageScrollerViewport
							ref={viewportRef}
							data-slot="readonly-thread-viewport"
							className={TRANSCRIPT_VIEWPORT_CLASS}
						>
							<div className={cn("mx-auto flex flex-1 flex-col pt-4", THREAD_COLUMN_WIDTH_CLASS)}>
								{body}
							</div>
						</MessageScrollerViewport>
						<ViewportChromeSync viewportRef={viewportRef} />
						<MessageScrollerButton />
					</MessageScroller>
				)}
			</Transcript>
		</div>
	);
};
