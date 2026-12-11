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

import type { WindowFrame, WindowResizeEdge } from "./desktop-layout";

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

function stopClickBubble(event: { stopPropagation: () => void }) {
	event.stopPropagation();
}

export const DesktopWindow: FC<{
	group: PaneGroup;
	selectedPaneId: string;
	frame: WindowFrame;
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
	const pane = group.tabs.find((tab) => tab.id === selectedPaneId) ?? group.tabs[0]!;
	const PaneIcon = paneInfo?.icon;
	const status = paneInfo?.status;
	const extraTabs = group.tabs.length - 1;

	// Park live pane portal hosts before this window unmounts so merges/detaches never reset iframes.
	useLayoutEffect(
		() => () => {
			if (windowRef.current) parkDescendants(windowRef.current);
		},
		[parkDescendants],
	);

	const windowStyle = maximized
		? { zIndex: frame.zIndex }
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
				minimized && "w-auto max-w-64 min-w-44",
			)}
			data-qa-id={`chat-pane-group-${group.id}`}
			data-desktop-window={group.id}
			data-pane-group-id={group.id}
			data-group-active={active ? "true" : undefined}
			data-pane-id={pane.id}
			data-pinned={group.pinned ? "true" : undefined}
			data-minimized={minimized ? "true" : undefined}
			data-window-z={frame.zIndex}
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
								!maximized && "cursor-grab touch-none active:cursor-grabbing",
							)}
							data-qa-id={`chat-pane-window-controls-${group.id}`}
							onPointerDown={
								maximized ? undefined : (event) => onStartMove(event, { threshold: 4 })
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
												onMinimize();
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
						</div>
						{minimized ? (
							<div
								className="flex h-full min-w-0 flex-1 cursor-grab touch-none items-center gap-1.5 px-2.5 text-xs select-none active:cursor-grabbing"
								data-qa-id={`chat-pane-minimized-chip-${group.id}`}
								onPointerDown={(event) => onStartMove(event, { threshold: 4 })}
								onDoubleClick={onMinimize}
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
							</div>
						) : (
							<div className="flex min-w-0 flex-1 flex-col">
								{renderGroupTabStrip(group.id, {
									active,
									selectedPaneId: pane.id,
									showPinned: false,
									onActivateGroup: onActivate,
									onSelectPane,
									...(!maximized ? { onGroupPointerDown: (event) => onStartMove(event) } : {}),
									...(onToggleExpand ? { onGroupDoubleClick: () => onToggleExpand(pane.id) } : {}),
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
