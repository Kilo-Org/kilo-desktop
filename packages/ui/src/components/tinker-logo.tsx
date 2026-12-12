import type { CSSProperties } from "react";

import { cn } from "@kilo-desktop/ui/lib/utils";

const TINKER_RED = "#ef402c";
const TINKER_YELLOW = "#ffce52";
const TINKER_BLUE = "#0155bf";
const TINKER_NODE = "#999999";

/**
 * The Thinking Machines Tinker brand mark (`tinker-mark.svg`). Renders in
 * `currentColor` for `"mono"` and in its primary-color strokes and neutral
 * corner nodes for `"color"`. Decorative by default — pass `label` when the
 * mark is the only thing naming its context.
 */
export function TinkerLogo({
	className,
	label,
	variant = "mono",
	style,
}: {
	className?: string | undefined;
	label?: string | undefined;
	variant?: "mono" | "color" | undefined;
	style?: CSSProperties | undefined;
}) {
	const horizontal = variant === "color" ? TINKER_RED : "currentColor";
	const vertical = variant === "color" ? TINKER_YELLOW : "currentColor";
	const diagonal = variant === "color" ? TINKER_BLUE : "currentColor";
	const node = variant === "color" ? TINKER_NODE : "currentColor";

	return (
		<svg
			viewBox="0 0 16 16"
			fill="none"
			data-slot="tinker-logo"
			{...(label ? { role: "img", "aria-label": label } : { "aria-hidden": true })}
			className={cn("size-8", className)}
			style={style}
		>
			<line x1="5.5" y1="3" x2="10.5" y2="3" stroke={horizontal} strokeWidth="1.25" />
			<line x1="13" y1="5.5" x2="13" y2="10.5" stroke={vertical} strokeWidth="1.25" />
			<line x1="10.5" y1="13" x2="5.5" y2="13" stroke={horizontal} strokeWidth="1.25" />
			<line x1="3" y1="10.5" x2="3" y2="5.5" stroke={vertical} strokeWidth="1.25" />
			<line
				x1="4.767767"
				y1="11.232233"
				x2="11.232233"
				y2="4.767767"
				stroke={diagonal}
				strokeWidth="1.25"
			/>
			<ellipse cx="3" cy="3" rx="1.5" ry="1.5" fill={node} />
			<ellipse cx="13" cy="3" rx="1.5" ry="1.5" fill={node} />
			<ellipse cx="13" cy="13" rx="1.5" ry="1.5" fill={node} />
			<ellipse cx="3" cy="13" rx="1.5" ry="1.5" fill={node} />
		</svg>
	);
}
