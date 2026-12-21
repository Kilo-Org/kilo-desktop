import type { CSSProperties } from "react";

import { cn } from "@kilo-desktop/ui/lib/utils";

/**
 * The Thinking Machines brand mark (four corner brackets, matching
 * `models.dev/logos/thinkingmachines.svg`). Decorative by default — pass
 * `label` when the mark is the only thing naming its context.
 */
export function ThinkingMachinesLogo({
	className,
	label,
	style,
}: {
	className?: string | undefined;
	label?: string | undefined;
	style?: CSSProperties | undefined;
}) {
	return (
		<svg
			viewBox="0 0 24 24"
			fill="currentColor"
			data-slot="thinking-machines-logo"
			{...(label ? { role: "img", "aria-label": label } : { "aria-hidden": true })}
			className={cn("size-8", className)}
			style={style}
		>
			<path d="M3 3h5v2H5v3H3V3zm13 0h5v5h-2V5h-3V3zM3 16h2v3h3v2H3v-5zm16 0h2v5h-5v-2h3v-3z" />
		</svg>
	);
}
