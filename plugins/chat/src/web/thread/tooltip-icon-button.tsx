import type { ComponentProps } from "react";

import { Button } from "@kilo-desktop/ui/components/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@kilo-desktop/ui/components/tooltip";
import { cn } from "@kilo-desktop/ui/lib/utils";

export interface TooltipIconButtonProps extends ComponentProps<typeof Button> {
	/** The button's name, shown as its tooltip and read by screen readers. */
	readonly tooltip: string;
	readonly side?: "top" | "bottom" | "left" | "right";
}

/** A small ghost icon button named by its tooltip. */
export function TooltipIconButton({
	tooltip,
	side = "bottom",
	className,
	children,
	...buttonProps
}: TooltipIconButtonProps) {
	const button = (
		<Button
			variant="ghost"
			size="icon-xs"
			{...buttonProps}
			className={cn("active:scale-90", className)}
		/>
	);
	return (
		<Tooltip>
			<TooltipTrigger render={button}>
				{children}
				<span className="sr-only">{tooltip}</span>
			</TooltipTrigger>
			<TooltipContent side={side}>{tooltip}</TooltipContent>
		</Tooltip>
	);
}
