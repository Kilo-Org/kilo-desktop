"use client";

import { Tooltip as TooltipPrimitive } from "@base-ui/react/tooltip";

import { cn } from "@kilo-desktop/ui/lib/utils";

// local: shared delay/handoff defaults, theme popover surface, and instant content-swap transitions
const TOOLTIP_DELAY_MS = 200;
const TOOLTIP_CLOSE_DELAY_MS = 75;
const TOOLTIP_TIMEOUT_MS = 400;

function TooltipProvider({
	delay = TOOLTIP_DELAY_MS,
	closeDelay = TOOLTIP_CLOSE_DELAY_MS,
	timeout = TOOLTIP_TIMEOUT_MS,
	...props
}: TooltipPrimitive.Provider.Props) {
	return (
		<TooltipPrimitive.Provider
			data-slot="tooltip-provider"
			delay={delay}
			closeDelay={closeDelay}
			timeout={timeout}
			{...props}
		/>
	);
}

const createTooltipHandle = TooltipPrimitive.createHandle;

function Tooltip<Payload>({ ...props }: TooltipPrimitive.Root.Props<Payload>) {
	return <TooltipPrimitive.Root data-slot="tooltip" {...props} />;
}

function TooltipTrigger<Payload>({ ...props }: TooltipPrimitive.Trigger.Props<Payload>) {
	return <TooltipPrimitive.Trigger data-slot="tooltip-trigger" {...props} />;
}

function TooltipContent({
	className,
	arrowClassName,
	side = "top",
	sideOffset = 4,
	align = "center",
	alignOffset = 0,
	positionMethod = "absolute",
	anchor,
	children,
	...props
}: TooltipPrimitive.Popup.Props &
	Pick<
		TooltipPrimitive.Positioner.Props,
		"align" | "alignOffset" | "side" | "sideOffset" | "positionMethod" | "anchor"
	> & {
		arrowClassName?: string;
	}) {
	return (
		<TooltipPrimitive.Portal>
			<TooltipPrimitive.Positioner
				anchor={anchor}
				align={align}
				positionMethod={positionMethod}
				alignOffset={alignOffset}
				side={side}
				sideOffset={sideOffset}
				className="isolate z-50"
			>
				<TooltipPrimitive.Popup
					data-slot="tooltip-content"
					className={cn(
						"z-50 inline-flex w-fit max-w-xs origin-(--transform-origin) items-center gap-1.5 rounded-md bg-popover px-3 py-1.5 text-xs text-popover-foreground shadow-md transition-[opacity,transform] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] data-starting-style:opacity-0 data-starting-style:scale-95 data-ending-style:opacity-0 data-ending-style:scale-95 data-[instant]:transition-none motion-reduce:transition-none has-data-[slot=kbd]:pr-1.5 **:data-[slot=kbd]:relative **:data-[slot=kbd]:isolate **:data-[slot=kbd]:z-50 **:data-[slot=kbd]:rounded-sm",
						className,
					)}
					{...props}
				>
					{children}
					<TooltipPrimitive.Arrow
						data-slot="tooltip-arrow"
						className={cn(
							"z-50 size-2.5 translate-y-[calc(-50%-2px)] rotate-45 rounded-[2px] bg-popover fill-popover data-[side=bottom]:top-1 data-[side=inline-end]:top-1/2! data-[side=inline-end]:-left-1 data-[side=inline-end]:-translate-y-1/2 data-[side=inline-start]:top-1/2! data-[side=inline-start]:-right-1 data-[side=inline-start]:-translate-y-1/2 data-[side=left]:top-1/2! data-[side=left]:-right-1 data-[side=left]:-translate-y-1/2 data-[side=right]:top-1/2! data-[side=right]:-left-1 data-[side=right]:-translate-y-1/2 data-[side=top]:-bottom-2.5",
							arrowClassName,
						)}
					/>
				</TooltipPrimitive.Popup>
			</TooltipPrimitive.Positioner>
		</TooltipPrimitive.Portal>
	);
}

export {
	TOOLTIP_DELAY_MS,
	Tooltip,
	TooltipTrigger,
	TooltipContent,
	TooltipProvider,
	createTooltipHandle,
};
