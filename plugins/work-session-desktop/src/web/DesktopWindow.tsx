import {
	ChevronDownIcon,
	Maximize2Icon,
	Minimize2Icon,
	MinusIcon,
	PinIcon,
	PinOffIcon,
} from "lucide-react";
import {
	useLayoutEffect,
	useRef,
	type FC,
	type PointerEvent as ReactPointerEvent,
	type ReactNode,
} from "react";

import type {
	PaneArrangementGroupBodyOptions,
	PaneArrangementGroupTabStripOptions,
	PaneArrangementPaneInfo,
	PaneGroup,
} from "@kilo-desktop/plugin-work-sessions/contracts";
import { Button } from "@kilo-desktop/ui/components/button";
import {
	PANE_TAB_STATUS_ICON_CLASS_NAME,
	PaneTabStatusIcon,
} from "@kilo-desktop/ui/components/pane-tabs";
import { Tabs } from "@kilo-desktop/ui/components/tabs";
import { Tooltip, TooltipContent, TooltipTrigger } from "@kilo-desktop/ui/components/tooltip";
import { cn } from "@kilo-desktop/ui/lib/utils";

import type { MinimizedDockSlot, WindowFrame, WindowResizeEdge } from "./desktop-layout";

const RESIZE_HANDLES: readonly {
	readonly edge: WindowResizeEdge;
	readonly className: string;
	readonly label: string;
}[] = [
	{ edge: "n", className: "inset-x-2 -top-1 h-2 cursor-ns-resize", label: "Resize window top" },
	{
		edge: "s",
		className: "inset-x-2 -bottom-1 h-2 cursor-ns-resize",
		label: "Resize window bottom",
	},
	{ edge: "e", className: "inset-y-2 -right-1 w-2 cursor-ew-resize", label: "Resize window right" },
	{ edge: "w", className: "inset-y-2 -left-1 w-2 cursor-ew-resize", label: "Resize window left" },
	{
		edge: "nw",
		className: "-top-1 -left-1 size-3 cursor-nwse-resize",
		label: "Resize window top-left",
	},
	{
		edge: "ne",
		className: "-top-1 -right-1 size-3 cursor-nesw-resize",
		label: "Resize window top-right",
	},
	{
		edge: "sw",
		className: "-bottom-1 -left-1 size-3 cursor-nesw-resize",
		label: "Resize window bottom-left",
	},
	{
		edge: "se",
		className: "-right-1 -bottom-1 size-3 cursor-nwse-resize",
		label: "Resize window bottom-right",
	},
];

const MINIMIZE_ANIMATION_MS = 340;
const RESTORE_ANIMATION_MS = 220;
const DOCK_REFLOW_ANIMATION_MS = 180;
const WINDOW_EASING = "cubic-bezier(0.22, 1, 0.36, 1)";

type RunningAnimation = {
	cancel: () => void;
};

function prefersReducedMotion(): boolean {
	return (
		typeof window !== "undefined" &&
		typeof window.matchMedia === "function" &&
		window.matchMedia("(prefers-reduced-motion: reduce)").matches
	);
}

function animateWindowFlip(
	element: HTMLElement,
	fromRect: DOMRect,
	toRect: DOMRect,
	duration: number,
): Animation | null {
	if (
		typeof element.animate !== "function" ||
		prefersReducedMotion() ||
		fromRect.width <= 0 ||
		fromRect.height <= 0 ||
		toRect.width <= 0 ||
		toRect.height <= 0
	) {
		return null;
	}
	const dx = fromRect.left - toRect.left;
	const dy = fromRect.top - toRect.top;
	const sx = fromRect.width / toRect.width;
	const sy = fromRect.height / toRect.height;
	if (
		Math.abs(dx) < 0.5 &&
		Math.abs(dy) < 0.5 &&
		Math.abs(sx - 1) < 0.01 &&
		Math.abs(sy - 1) < 0.01
	) {
		return null;
	}
	return element.animate(
		[
			{
				transformOrigin: "top left",
				transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})`,
				opacity: 0.85,
			},
			{
				transformOrigin: "top left",
				transform: "translate(0px, 0px) scale(1, 1)",
				opacity: 1,
			},
		],
		{ duration, easing: WINDOW_EASING },
	);
}

/**
 * Animates a window shrinking into its right-hand dock slot via a lightweight frame ghost
 * while the docked chip arrives at 1:1 scale (avoiding stretched chip typography).
 */
function animateMinimizeToDock(
	element: HTMLElement,
	fromRect: DOMRect,
	toRect: DOMRect,
	zIndex: number,
	onSettled: () => void,
): RunningAnimation | null {
	if (
		typeof element.animate !== "function" ||
		prefersReducedMotion() ||
		fromRect.width <= 0 ||
		fromRect.height <= 0 ||
		toRect.width <= 0 ||
		toRect.height <= 0
	) {
		return null;
	}

	let ghost: HTMLDivElement | null = null;
	let ghostAnimation: Animation | null = null;
	const surface = element.offsetParent instanceof HTMLElement ? element.offsetParent : null;
	if (surface) {
		const surfaceRect = surface.getBoundingClientRect();
		ghost = element.ownerDocument.createElement("div");
		ghost.setAttribute("aria-hidden", "true");
		ghost.style.position = "absolute";
		ghost.style.pointerEvents = "none";
		ghost.style.left = `${fromRect.left - surfaceRect.left}px`;
		ghost.style.top = `${fromRect.top - surfaceRect.top}px`;
		ghost.style.width = `${fromRect.width}px`;
		ghost.style.height = `${fromRect.height}px`;
		ghost.style.zIndex = String(zIndex);
		ghost.style.borderRadius = "var(--radius)";
		ghost.style.background = "var(--card)";
		ghost.style.boxShadow =
			"0 0 0 0.5px var(--pane-hairline, var(--border)), 0 20px 25px -5px rgb(0 0 0 / 0.12)";
		surface.append(ghost);

		const dx = toRect.left - fromRect.left;
		const dy = toRect.top - fromRect.top;
		const sx = toRect.width / fromRect.width;
		const sy = toRect.height / fromRect.height;
		ghostAnimation = ghost.animate(
			[
				{
					transformOrigin: "top left",
					transform: "translate(0px, 0px) scale(1, 1)",
					opacity: 0.85,
				},
				{
					offset: 0.7,
					opacity: 0.6,
				},
				{
					transformOrigin: "top left",
					transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})`,
					opacity: 0,
				},
			],
			{ duration: MINIMIZE_ANIMATION_MS, easing: WINDOW_EASING },
		);
	}

	const chipAnimation = element.animate(
		[
			{ transform: "translateX(8px) scale(0.94)", opacity: 0 },
			{ transform: "translateX(0px) scale(1)", opacity: 1 },
		],
		{
			duration: MINIMIZE_ANIMATION_MS - 120,
			delay: 120,
			easing: WINDOW_EASING,
			fill: "backwards",
		},
	);

	let cleaned = false;
	const cleanupGhost = () => {
		ghost?.remove();
		ghost = null;
	};
	const settle = () => {
		if (cleaned) return;
		cleaned = true;
		cleanupGhost();
		onSettled();
	};

	if (ghostAnimation) {
		ghostAnimation.onfinish = cleanupGhost;
		ghostAnimation.oncancel = cleanupGhost;
	}
	chipAnimation.onfinish = settle;
	chipAnimation.oncancel = settle;

	return {
		cancel() {
			ghostAnimation?.cancel();
			chipAnimation.cancel();
			settle();
		},
	};
}

function stopClickBubble(event: { stopPropagation: () => void }) {
	event.stopPropagation();
}

export const DesktopWindow: FC<{
	group: PaneGroup;
	selectedPaneId: string;
	frame: WindowFrame;
	dockSlot?: MinimizedDockSlot;
	active: boolean;
	multipleWindows: boolean;
	minimized: boolean;
	maximized: boolean;
	hidden: boolean;
	interacting: boolean;
	onActivate: () => void;
	onSelectPane: (paneId: string) => void;
	onMinimize: () => void;
	onPin: () => void;
	onToggleExpand?: (paneId: string) => void;
	onStartMove: (event: ReactPointerEvent<HTMLElement>, options?: { threshold?: number }) => void;
	onStartResize: (edge: WindowResizeEdge, event: ReactPointerEvent<HTMLDivElement>) => void;
	onDetachPane: (paneId: string, point: { x: number; y: number }) => void;
	renderGroupTabStrip: (groupId: string, options: PaneArrangementGroupTabStripOptions) => ReactNode;
	renderGroupBody: (groupId: string, options: PaneArrangementGroupBodyOptions) => ReactNode;
	paneInfo?: PaneArrangementPaneInfo;
	parkDescendants: (element: HTMLElement) => void;
}> = ({
	group,
	selectedPaneId,
	frame,
	dockSlot,
	active,
	multipleWindows,
	minimized,
	maximized,
	hidden,
	interacting,
	onActivate,
	onSelectPane,
	onMinimize,
	onPin,
	onToggleExpand,
	onStartMove,
	onStartResize,
	onDetachPane,
	renderGroupTabStrip,
	renderGroupBody,
	paneInfo,
	parkDescendants,
}) => {
	const windowRef = useRef<HTMLDivElement>(null);
	const pendingFromRectRef = useRef<DOMRect | null>(null);
	const prevStateRef = useRef<{
		minimized: boolean;
		column: number | undefined;
		row: number | undefined;
		right: number | undefined;
		top: number | undefined;
		rect: DOMRect | null;
	} | null>(null);
	const activeAnimationRef = useRef<RunningAnimation | null>(null);
	const pane = group.tabs.find((tab) => tab.id === selectedPaneId) ?? group.tabs[0]!;
	const PaneIcon = paneInfo?.icon;
	const status = paneInfo?.status;
	const extraTabs = group.tabs.length - 1;

	const triggerMinimize = () => {
		const element = windowRef.current;
		if (element) {
			activeAnimationRef.current?.cancel();
			activeAnimationRef.current = null;
			pendingFromRectRef.current = element.getBoundingClientRect();
		}
		onMinimize();
	};

	// Park live pane portal hosts before this window unmounts so merges/detaches never reset iframes.
	useLayoutEffect(
		() => () => {
			activeAnimationRef.current?.cancel();
			activeAnimationRef.current = null;
			if (windowRef.current) parkDescendants(windowRef.current);
		},
		[parkDescendants],
	);

	const dockColumn = dockSlot?.column;
	const dockRow = dockSlot?.row;
	const dockRight = dockSlot?.right;
	const dockTop = dockSlot?.top;
	const dockZIndex = dockSlot?.zIndex;

	// Animate transitions into/out of the right-hand minimized dock (and dock slot reflows)
	// using GPU-composited transforms without forcing layout reads during drag or resize.
	useLayoutEffect(() => {
		const element = windowRef.current;
		if (!element || hidden) return;

		const prev = prevStateRef.current;
		const toggledMinimized = prev !== null && prev.minimized !== minimized;
		const dockSlotMoved =
			prev !== null &&
			prev.minimized &&
			minimized &&
			(prev.column !== dockColumn || prev.row !== dockRow);

		const pendingFrom = pendingFromRectRef.current;
		pendingFromRectRef.current = null;

		if (toggledMinimized || dockSlotMoved) {
			activeAnimationRef.current?.cancel();
			activeAnimationRef.current = null;
		}

		const nextRect = element.getBoundingClientRect();
		if (toggledMinimized && minimized) {
			const fromRect = pendingFrom ?? prev.rect;
			if (fromRect) {
				const running = animateMinimizeToDock(
					element,
					fromRect,
					nextRect,
					dockZIndex ?? 1200,
					() => {
						if (activeAnimationRef.current === running) activeAnimationRef.current = null;
					},
				);
				if (running) activeAnimationRef.current = running;
			}
		} else {
			let fromRect: DOMRect | null = null;
			if (toggledMinimized) {
				fromRect = pendingFrom ?? prev.rect;
			} else if (
				dockSlotMoved &&
				prev.right !== undefined &&
				prev.top !== undefined &&
				dockRight !== undefined &&
				dockTop !== undefined
			) {
				// Compute dock reflow delta in right-anchored coordinates so viewport width changes never skew X.
				const dx = dockRight - prev.right;
				const dy = prev.top - dockTop;
				fromRect = new DOMRect(
					nextRect.left + dx,
					nextRect.top + dy,
					nextRect.width,
					nextRect.height,
				);
			}

			if (fromRect) {
				const animation = animateWindowFlip(
					element,
					fromRect,
					nextRect,
					toggledMinimized ? RESTORE_ANIMATION_MS : DOCK_REFLOW_ANIMATION_MS,
				);
				if (animation) {
					const running: RunningAnimation = { cancel: () => animation.cancel() };
					activeAnimationRef.current = running;
					const clear = () => {
						if (activeAnimationRef.current === running) activeAnimationRef.current = null;
					};
					animation.onfinish = clear;
					animation.oncancel = clear;
				}
			}
		}

		prevStateRef.current = {
			minimized,
			column: dockColumn,
			row: dockRow,
			right: dockRight,
			top: dockTop,
			rect: nextRect.width > 0 && nextRect.height > 0 ? nextRect : (prev?.rect ?? null),
		};
	}, [minimized, hidden, dockColumn, dockRow, dockRight, dockTop, dockZIndex]);

	const effectiveZIndex = dockSlot ? dockSlot.zIndex : frame.zIndex;
	const windowStyle = maximized
		? { zIndex: frame.zIndex }
		: minimized && dockSlot
			? {
					right: dockSlot.right,
					top: dockSlot.top,
					width: dockSlot.width,
					zIndex: dockSlot.zIndex,
				}
			: minimized
				? { left: frame.x, top: frame.y, zIndex: frame.zIndex }
				: {
						left: frame.x,
						top: frame.y,
						width: frame.width,
						height: frame.height,
						zIndex: frame.zIndex,
					};

	return (
		<div
			ref={windowRef}
			className={cn(
				"pane-group absolute flex min-h-0 min-w-0 flex-col [--pane-raised:color-mix(in_srgb,var(--color-card)_50%,var(--pane-raised-tint,var(--color-accent)))] [--pane-surface:var(--color-card)]",
				maximized && "inset-0 p-0",
			)}
			data-qa-id={`chat-pane-group-${group.id}`}
			data-desktop-window={group.id}
			data-pane-group-id={group.id}
			data-group-active={active ? "true" : undefined}
			data-pane-id={pane.id}
			data-pinned={group.pinned ? "true" : undefined}
			data-minimized={minimized ? "true" : undefined}
			data-minimized-column={dockSlot?.column}
			data-minimized-row={dockSlot?.row}
			data-window-z={effectiveZIndex}
			hidden={hidden}
			style={windowStyle}
		>
			<Tabs value={pane.id} className="flex min-h-0 min-w-0 flex-1 flex-col">
				<div
					className={cn(
						"pane-edge bg-pane group/island relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-lg transition-shadow",
						active && !maximized && !minimized && multipleWindows
							? "ring-ring/20 shadow-xl"
							: "shadow-md",
					)}
					data-qa-id="chat-pane-island"
					data-active={(active && !maximized && !minimized && multipleWindows) || undefined}
				>
					<div className="flex h-10 min-w-0 shrink-0 items-center">
						<div
							className={cn(
								"flex h-full shrink-0 items-center gap-0.5 border-r border-(--pane-hairline) px-1.5",
								!maximized && !minimized && "cursor-grab touch-none active:cursor-grabbing",
							)}
							data-qa-id={`chat-pane-window-controls-${group.id}`}
							onPointerDown={
								maximized || minimized ? undefined : (event) => onStartMove(event, { threshold: 4 })
							}
						>
							<Tooltip>
								<TooltipTrigger
									render={
										<Button
											type="button"
											variant="ghost"
											size="icon-xs"
											aria-label={minimized ? "Restore window" : "Minimize window"}
											aria-pressed={minimized}
											data-qa-id={`chat-pane-minimize-${group.id}`}
											onClick={(event) => {
												stopClickBubble(event);
												triggerMinimize();
											}}
										/>
									}
								>
									{minimized ? (
										<ChevronDownIcon className="size-3.5" />
									) : (
										<MinusIcon className="size-3.5" />
									)}
								</TooltipTrigger>
								<TooltipContent side="bottom">
									{minimized ? "Restore window" : "Minimize window"}
								</TooltipContent>
							</Tooltip>
							{!minimized && onToggleExpand ? (
								<Tooltip>
									<TooltipTrigger
										render={
											<Button
												type="button"
												variant={maximized ? "secondary" : "ghost"}
												size="icon-xs"
												aria-label={maximized ? "Restore window" : "Maximize window"}
												aria-pressed={maximized}
												data-qa-id={`chat-pane-maximize-${group.id}`}
												onClick={(event) => {
													stopClickBubble(event);
													onToggleExpand(pane.id);
												}}
											/>
										}
									>
										{maximized ? (
											<Minimize2Icon className="size-3.5" />
										) : (
											<Maximize2Icon className="size-3.5" />
										)}
									</TooltipTrigger>
									<TooltipContent side="bottom">
										{maximized ? "Restore window" : "Maximize window"}
									</TooltipContent>
								</Tooltip>
							) : null}
							{!minimized ? (
								<Tooltip>
									<TooltipTrigger
										render={
											<Button
												type="button"
												variant={group.pinned ? "secondary" : "ghost"}
												size="icon-xs"
												aria-label={group.pinned ? "Unpin window" : "Keep on top"}
												aria-pressed={group.pinned}
												data-qa-id={`chat-pane-pin-${group.id}`}
												onClick={(event) => {
													stopClickBubble(event);
													onPin();
												}}
											/>
										}
									>
										{group.pinned ? (
											<PinOffIcon className="size-3.5" />
										) : (
											<PinIcon className="size-3.5" />
										)}
									</TooltipTrigger>
									<TooltipContent side="bottom">
										{group.pinned ? "Unpin window" : "Keep on top"}
									</TooltipContent>
								</Tooltip>
							) : null}
						</div>
						{minimized ? (
							<button
								type="button"
								className="hover:bg-accent/50 flex h-full min-w-0 flex-1 cursor-pointer items-center gap-1.5 px-2.5 text-left text-xs select-none"
								data-qa-id={`chat-pane-minimized-chip-${group.id}`}
								onClick={(event) => {
									stopClickBubble(event);
									triggerMinimize();
								}}
							>
								{PaneIcon ? (
									<PaneTabStatusIcon status={status}>
										<PaneIcon
											className={cn(
												"size-3.5 shrink-0",
												status ? PANE_TAB_STATUS_ICON_CLASS_NAME[status] : undefined,
											)}
											{...(paneInfo?.iconKey ? { iconKey: paneInfo.iconKey } : {})}
											{...(status ? { status } : {})}
											aria-hidden
										/>
									</PaneTabStatusIcon>
								) : null}
								<span className="min-w-0 truncate font-medium">
									{paneInfo?.title ?? pane.title}
								</span>
								{extraTabs > 0 ? (
									<span className="bg-muted text-muted-foreground shrink-0 rounded px-1 text-[10px] leading-4 font-medium">
										+{extraTabs}
									</span>
								) : null}
							</button>
						) : (
							<div className="flex min-w-0 flex-1 flex-col">
								{renderGroupTabStrip(group.id, {
									active,
									selectedPaneId: pane.id,
									showPinned: false,
									onActivateGroup: onActivate,
									onSelectPane,
									...(!maximized ? { onGroupPointerDown: (event) => onStartMove(event) } : {}),
									onDetachPane,
								})}
							</div>
						)}
					</div>
					<div
						className={cn(
							"group/desktop-body relative flex min-h-0 min-w-0 flex-1 flex-col",
							minimized && "hidden",
						)}
						hidden={minimized}
					>
						{renderGroupBody(group.id, {
							active,
							selectedPaneId: pane.id,
							interacting,
							hidden: minimized,
						})}
						{!active && !minimized && !maximized ? (
							<div
								className="absolute inset-0 z-10 hidden group-has-[iframe]/desktop-body:block group-has-[webview]/desktop-body:block"
								data-qa-id={`chat-pane-window-focus-shield-${group.id}`}
								aria-hidden
								onPointerDown={(event) => {
									if (event.button !== 0) return;
									const body = event.currentTarget.parentElement;
									onActivate();
									requestAnimationFrame(() => {
										const frame = body?.querySelector<HTMLElement>(
											"[data-qa-id^='chat-pane-content-'] iframe, [data-qa-id^='chat-pane-content-'] webview",
										);
										frame?.focus();
									});
								}}
							/>
						) : null}
					</div>
				</div>
			</Tabs>
			{!maximized && !minimized
				? RESIZE_HANDLES.map((handle) => (
						<div
							key={handle.edge}
							role="separator"
							aria-label={handle.label}
							className={cn("absolute z-20 touch-none", handle.className)}
							data-qa-id={`chat-pane-window-resize-${group.id}-${handle.edge}`}
							onPointerDown={(event) => onStartResize(handle.edge, event)}
						/>
					))
				: null}
		</div>
	);
};
