import { type ReactNode, useEffect, useRef, useState } from "react";
import { BookOpenIcon } from "lucide-react";

import { Kbd } from "@kilo-desktop/ui/components/kbd";
import { Tooltip, TooltipContent, TooltipTrigger } from "@kilo-desktop/ui/components/tooltip";
import { useStableCallback } from "@kilo-desktop/ui/hooks/use-stable";
import {
	blockBox,
	blockIndexAt,
	blockIndexOf,
	readingBlocks,
	type ReadingBlock,
} from "@kilo-desktop/ui/lib/reading/blocks";

export interface FocusRailTarget {
	/** The reading surface (`[data-reading-surface]`) holding the block. */
	readonly surface: HTMLElement;
	readonly block: ReadingBlock;
	/** The block's index among the surface's reading blocks. */
	readonly index: number;
}

export interface FocusRailProps {
	/**
	 * The positioned element the rail overlays (`position: relative`).
	 */
	readonly host: HTMLElement | null;
	/** Standalone Reading Mode action, ignored when renderActions is supplied. */
	readonly onFocusFrom?: (target: FocusRailTarget) => void;
	readonly renderActions?: (target: FocusRailTarget, dismiss: () => void) => ReactNode;
	/** Which surfaces offer the rail; reading surfaces by default. */
	readonly surfaceSelector?: string;
	/** The Reading Mode shortcut as shown to the person, e.g. "⌘⇧F". */
	readonly shortcut?: string;
	/**
	 * "outside" sits the rail just beyond the host's right edge when its
	 * parent leaves room (a centred transcript column), else inside it.
	 */
	readonly placement?: "inside" | "outside";
	readonly qaId?: string;
}

const RAIL_VISUAL_SIZE = 32;
/** Extra invisible hit-area padding around the 32px circle (~19% wider / ~41% larger click target). */
const RAIL_HIT_PADDING = 3;
const RAIL_SIZE = RAIL_VISUAL_SIZE + RAIL_HIT_PADDING * 2;
const STACK_LIMIT = 240;

interface Anchor {
	readonly target: FocusRailTarget;
	/** Visible bounds and block coordinates relative to the positioned host. */
	readonly top: number;
	readonly bottom: number;
	readonly blockTop: number;
	readonly blockBottom: number;
	readonly surfaceRight: number;
	readonly hostWidth: number;
	readonly gutter: number;
}

/** How far the bridge reaches back over the host's edge, so rounding leaves no gap. */
const BRIDGE_OVERLAP = 2;

/** The rail and its bridge: the pointer over either keeps the rail locked on its block. */
const RAIL_PART = "[data-focus-rail-part]";

const CLIPS = new Set(["auto", "scroll", "hidden", "clip"]);

/** The part of the viewport an element can show in: the window cut by every clipping ancestor. */
function visibleArea(element: Element) {
	let top = 0;
	let bottom = window.innerHeight;
	let right = window.innerWidth;
	for (let node: Element | null = element; node; node = node.parentElement) {
		const style = getComputedStyle(node);
		if (!CLIPS.has(style.overflowY) && !CLIPS.has(style.overflowX)) continue;
		const box = node.getBoundingClientRect();
		if (CLIPS.has(style.overflowY)) {
			top = Math.max(top, box.top + node.clientTop);
			bottom = Math.min(bottom, box.top + node.clientTop + node.clientHeight);
		}
		if (CLIPS.has(style.overflowX))
			right = Math.min(right, box.left + node.clientLeft + node.clientWidth);
	}
	return { top, bottom, right };
}

function resolveTargetInSurface(
	surface: HTMLElement,
	element: Element | null,
	y: number,
): FocusRailTarget | null {
	const blocks = readingBlocks(surface);
	if (blocks.length === 0) return null;
	const direct = blockIndexOf(blocks, element);
	const index = direct >= 0 ? direct : blockIndexAt(blocks, y);
	const block = blocks[index];
	return block ? { surface, block, index } : null;
}

export interface FocusRailButtonProps {
	readonly title: string;
	readonly icon?: ReactNode;
	readonly iconOnly?: boolean | undefined;
	readonly shortcut?: string | undefined;
	readonly disabled?: boolean | undefined;
	readonly onClick: () => void;
	readonly qaId: string;
}

export function FocusRailButton({
	title,
	icon,
	iconOnly,
	shortcut,
	disabled,
	onClick,
	qaId,
}: FocusRailButtonProps) {
	return (
		<Tooltip disableHoverablePopup>
			<TooltipTrigger
				render={
					<button
						type="button"
						aria-label={title}
						data-qa-id={qaId}
						disabled={disabled}
						onClick={onClick}
						style={{ height: RAIL_SIZE, width: iconOnly ? RAIL_SIZE : undefined }}
						className="group flex max-w-full shrink-0 items-center justify-center rounded-full p-[3px] outline-none disabled:opacity-50"
					/>
				}
			>
				<span className="bg-popover border-border-subtle text-muted-foreground group-hover:text-foreground group-hover:bg-state-hover group-focus-visible:ring-ring/50 flex size-full items-center justify-center rounded-full border shadow-sm group-focus-visible:ring-2">
					{iconOnly ? (
						icon
					) : (
						<span className="flex min-w-0 items-center gap-1.5 px-2 text-xs font-medium [&>svg]:size-3.5 [&>svg]:shrink-0">
							{icon}
							<span className="truncate">{title}</span>
						</span>
					)}
				</span>
			</TooltipTrigger>
			{/* A tooltip over the button must not take the pointer away from the rail. */}
			<TooltipContent side="left" className="pointer-events-none flex items-center gap-2">
				{title}
				{shortcut ? <Kbd>{shortcut}</Kbd> : null}
			</TooltipContent>
		</Tooltip>
	);
}

function readFromHere(
	target: FocusRailTarget,
	onFocusFrom: NonNullable<FocusRailProps["onFocusFrom"]>,
	qaId: string,
	shortcut?: string,
) {
	return (
		<FocusRailButton
			title="Read from here"
			iconOnly
			icon={<BookOpenIcon aria-hidden="true" className="size-3.5" />}
			shortcut={shortcut}
			qaId={`${qaId}-button`}
			onClick={() => onFocusFrom(target)}
		/>
	);
}

/** The bridge keeps the target locked while crossing the gap from any line of its block. */
export function FocusRail({
	host,
	onFocusFrom,
	renderActions,
	surfaceSelector = "[data-reading-surface]",
	shortcut,
	placement: side = "inside",
	qaId = "focus-rail",
}: FocusRailProps) {
	const [anchor, setAnchor] = useState<Anchor | null>(null);
	const [size, setSize] = useState({ width: RAIL_SIZE, height: RAIL_SIZE });
	const railRef = useRef<HTMLDivElement | null>(null);
	const measure = useStableCallback((rail: HTMLDivElement) => {
		railRef.current = rail;
		const update = () => {
			const { width, height } = rail.getBoundingClientRect();
			setSize((prev) =>
				prev.width === width && prev.height === height ? prev : { width, height },
			);
		};
		update();
		const observer = new ResizeObserver(update);
		observer.observe(rail);
		return () => {
			railRef.current = null;
			observer.disconnect();
		};
	});
	const activeTargetRef = useRef<FocusRailTarget | null>(null);
	const hide = useStableCallback(() => {
		activeTargetRef.current = null;
		setAnchor(null);
	});

	useEffect(() => {
		if (!host) return;
		let pressed = false;
		let frame = 0;
		let pointer: { x: number; y: number; overRail: boolean } | null = null;

		const placeForTarget = (target: FocusRailTarget) => {
			const area = visibleArea(host);
			const box = blockBox(target.block);
			const visibleTop = Math.max(area.top, box.top);
			const visibleBottom = Math.min(area.bottom, box.bottom);
			if (visibleBottom <= visibleTop) return hide();

			const hostBox = host.getBoundingClientRect();
			const surfaceBox = target.surface.getBoundingClientRect();
			const parentRight = host.parentElement?.getBoundingClientRect().right ?? hostBox.right;
			const offset = host.scrollTop - hostBox.top - host.clientTop;
			const next = {
				target,
				top: area.top + offset,
				bottom: area.bottom + offset,
				blockTop: visibleTop + offset,
				blockBottom: visibleBottom + offset,
				surfaceRight: Math.min(surfaceBox.right, hostBox.right) - hostBox.left - host.clientLeft,
				hostWidth: Math.min(host.clientWidth, area.right - hostBox.left - host.clientLeft),
				gutter: Math.min(parentRight, area.right) - hostBox.right,
			};

			activeTargetRef.current = target;
			setAnchor((prev) => {
				if (
					prev &&
					prev.target.surface === target.surface &&
					prev.target.index === target.index &&
					prev.target.block.elements[0] === target.block.elements[0] &&
					prev.top === next.top &&
					prev.bottom === next.bottom &&
					prev.blockTop === next.blockTop &&
					prev.blockBottom === next.blockBottom &&
					prev.surfaceRight === next.surfaceRight &&
					prev.hostWidth === next.hostWidth &&
					prev.gutter === next.gutter
				) {
					return prev;
				}
				return next;
			});
		};

		const placeFromElement = (element: Element | null, y: number) => {
			if (element?.closest(RAIL_PART)) return;
			const surface = element?.closest<HTMLElement>(surfaceSelector) ?? null;
			if (!surface || !host.contains(surface)) return hide();
			const target = resolveTargetInSurface(surface, element, y);
			if (!target) return hide();
			placeForTarget(target);
		};

		const selecting = () => {
			const selection = globalThis.getSelection?.();
			return Boolean(selection && !selection.isCollapsed);
		};

		const focused = () => railRef.current?.querySelector(":focus-visible");

		const onMove = (event: PointerEvent) => {
			const target = event.target instanceof Element ? event.target : null;
			pointer = {
				x: event.clientX,
				y: event.clientY,
				overRail: Boolean(target?.closest(RAIL_PART)),
			};
			if (focused() || (pointer.overRail && !pressed)) return;
			if (pressed || event.buttons !== 0 || selecting()) return hide();
			placeFromElement(target, event.clientY);
		};

		const onDown = (event: PointerEvent) => {
			if (!(event.target instanceof Node) || railRef.current?.contains(event.target)) return;
			pressed = host.contains(event.target);
			if (activeTargetRef.current) hide();
		};

		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key !== "Escape" || !activeTargetRef.current) return;
			hide();
		};

		const onUp = () => {
			pressed = false;
		};

		const onLeave = () => {
			pointer = null;
			if (!focused()) hide();
		};

		const onScroll = (event: Event) => {
			if (event.target instanceof Element && event.target.closest(RAIL_PART)) return;
			if (!activeTargetRef.current || frame) return;
			frame = requestAnimationFrame(() => {
				frame = 0;
				if (!activeTargetRef.current) return;
				if (focused() || pointer?.overRail) return placeForTarget(activeTargetRef.current);
				if (!pointer) return hide();
				const under = document.elementFromPoint(pointer.x, pointer.y);
				if (under?.closest(RAIL_PART)) return placeForTarget(activeTargetRef.current);
				placeFromElement(under, pointer.y);
			});
		};

		const resize = new ResizeObserver(() => {
			if (activeTargetRef.current) placeForTarget(activeTargetRef.current);
		});
		resize.observe(host);
		if (host.parentElement) resize.observe(host.parentElement);
		host.addEventListener("pointermove", onMove);
		window.addEventListener("pointerdown", onDown, true);
		window.addEventListener("keydown", onKeyDown, true);
		window.addEventListener("pointerup", onUp);
		host.addEventListener("pointerleave", onLeave);
		window.addEventListener("scroll", onScroll, { capture: true, passive: true });
		window.addEventListener("resize", onScroll);
		return () => {
			resize.disconnect();
			host.removeEventListener("pointermove", onMove);
			window.removeEventListener("pointerdown", onDown, true);
			window.removeEventListener("keydown", onKeyDown, true);
			window.removeEventListener("pointerup", onUp);
			host.removeEventListener("pointerleave", onLeave);
			window.removeEventListener("scroll", onScroll, { capture: true });
			window.removeEventListener("resize", onScroll);
			if (frame) cancelAnimationFrame(frame);
		};
	}, [host, surfaceSelector, hide]);

	if (!anchor) return null;
	const actions = renderActions
		? renderActions(anchor.target, hide)
		: onFocusFrom
			? readFromHere(anchor.target, onFocusFrom, qaId, shortcut)
			: null;
	if (!actions) return null;
	const { blockTop, blockBottom, hostWidth } = anchor;
	const center = blockTop + Math.min((blockBottom - blockTop) / 2, 20);
	const top = Math.max(anchor.top, Math.min(center - RAIL_SIZE / 2, anchor.bottom - size.height));
	const margin = hostWidth - anchor.surfaceRight + Math.max(0, anchor.gutter);
	const outside =
		side === "outside" &&
		(renderActions ? margin >= RAIL_SIZE : anchor.gutter >= RAIL_VISUAL_SIZE + 8);
	const maxWidth = side === "outside" ? Math.max(RAIL_SIZE, margin) : hostWidth;
	const maxHeight = Math.min(STACK_LIMIT, anchor.bottom - anchor.top);
	const left = outside
		? Math.min(
				hostWidth + 6 - RAIL_HIT_PADDING,
				hostWidth + Math.max(0, anchor.gutter) - size.width,
			)
		: Math.max(0, hostWidth - size.width - (8 - RAIL_HIT_PADDING));
	const bridgeLeft = anchor.surfaceRight - BRIDGE_OVERLAP;
	const bridgeTop = Math.min(top, blockTop);
	return (
		<>
			{left <= bridgeLeft || !size.width || !size.height ? null : (
				<span
					aria-hidden="true"
					data-focus-rail-part=""
					data-qa-id={`${qaId}-bridge`}
					className="absolute z-10"
					style={{
						top: bridgeTop,
						height: Math.max(top + size.height, blockBottom) - bridgeTop,
						left: bridgeLeft,
						width: left + size.width - bridgeLeft,
					}}
				/>
			)}
			<div
				ref={measure}
				onBlur={(event) => {
					if (!event.currentTarget.contains(event.relatedTarget)) hide();
				}}
				data-focus-rail-part=""
				data-qa-id={qaId}
				className="absolute z-10 flex w-max flex-col items-end overscroll-contain empty:hidden"
				style={{
					top,
					left,
					maxHeight,
					maxWidth: Math.min(STACK_LIMIT, hostWidth, maxWidth),
					overflowY: size.height >= maxHeight ? "auto" : "visible",
				}}
			>
				{actions}
			</div>
		</>
	);
}
