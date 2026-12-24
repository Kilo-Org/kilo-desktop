import { Slider as SliderPrimitive } from "@base-ui/react/slider";
import type { ReactNode } from "react";

import { cn } from "@kilo-desktop/ui/lib/utils";

function Slider({
	className,
	defaultValue,
	value,
	min = 0,
	max = 100,
	trackClassName,
	thumbClassName,
	showRange = true,
	formatValue,
	...props
}: SliderPrimitive.Root.Props & {
	// local: styling hooks and a value bubble (not in stock).
	/** Replaces the track's look, e.g. a gradient. */
	trackClassName?: string | undefined;
	thumbClassName?: string | undefined;
	/** Fills the track up to the thumb (default true); off for a track that is its own scale. */
	showRange?: boolean | undefined;
	/** Shows the value in a bubble above the thumb. */
	formatValue?: ((value: number) => ReactNode) | undefined;
}) {
	// local: stock falls back to `[min, max]`, which turns scalar or omitted
	// values into a two-thumb range. Only arrays mean a range.
	const thumbCount = Array.isArray(value)
		? value.length
		: Array.isArray(defaultValue)
			? defaultValue.length
			: 1;

	return (
		<SliderPrimitive.Root
			className={cn("data-horizontal:w-full data-vertical:h-full", className)}
			data-slot="slider"
			defaultValue={defaultValue}
			value={value}
			min={min}
			max={max}
			thumbAlignment="edge"
			{...props}
		>
			<SliderPrimitive.Control className="relative flex w-full touch-none items-center select-none data-disabled:opacity-50 data-horizontal:py-1 data-vertical:h-full data-vertical:min-h-40 data-vertical:w-auto data-vertical:flex-col">
				<SliderPrimitive.Track
					data-slot="slider-track"
					className={cn(
						"bg-muted relative grow overflow-hidden rounded-full select-none data-horizontal:h-1 data-horizontal:w-full data-vertical:h-full data-vertical:w-1",
						trackClassName,
					)}
				>
					{showRange ? (
						<SliderPrimitive.Indicator
							data-slot="slider-range"
							className="bg-primary select-none data-horizontal:h-full data-vertical:w-full"
						/>
					) : null}
				</SliderPrimitive.Track>
				{Array.from({ length: thumbCount }, (_, index) => (
					<SliderPrimitive.Thumb
						data-slot="slider-thumb"
						key={index}
						className={cn(
							"border-ring ring-ring/50 relative block size-3 shrink-0 rounded-full border bg-white transition-[color,box-shadow] select-none after:absolute after:-inset-2 hover:ring-3 focus-visible:ring-3 focus-visible:outline-hidden active:ring-3 disabled:pointer-events-none disabled:opacity-50",
							thumbClassName,
						)}
					>
						{formatValue ? (
							<SliderPrimitive.Value
								data-slot="slider-value"
								className="bg-popover text-foreground pointer-events-none absolute bottom-full left-1/2 mb-1.5 flex h-5 -translate-x-1/2 items-center rounded-md px-1.5 font-mono text-xs font-medium whitespace-nowrap shadow-[inset_0_0_0_1px_rgb(212_212_212/0.1)]"
							>
								{(_formatted, values) => formatValue(values[index] ?? 0)}
							</SliderPrimitive.Value>
						) : null}
					</SliderPrimitive.Thumb>
				))}
			</SliderPrimitive.Control>
		</SliderPrimitive.Root>
	);
}

export { Slider };
