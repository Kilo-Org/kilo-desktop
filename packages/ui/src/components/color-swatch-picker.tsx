import {
	useEffect,
	useRef,
	useState,
	type ComponentProps,
	type KeyboardEvent,
	type PointerEvent,
} from "react";
import { PipetteIcon } from "lucide-react";

import { Button } from "@kilo-desktop/ui/components/button";
import { Input } from "@kilo-desktop/ui/components/input";
import { Popover, PopoverContent, PopoverTrigger } from "@kilo-desktop/ui/components/popover";
import { ToggleGroup, ToggleGroupItem } from "@kilo-desktop/ui/components/toggle-group";
import { Tooltip, TooltipContent, TooltipTrigger } from "@kilo-desktop/ui/components/tooltip";
import { cn } from "@kilo-desktop/ui/lib/utils";

type ColorSwatch = {
	value: string;
	/** Colour name: the tooltip and accessible name. */
	label: string;
	/** CSS colour. Omit for a text option such as "Theme". */
	color?: string;
	qaId?: string;
};

type CustomColorOption = {
	/**
	 * The custom colour shown on the custom swatch (selected when it equals
	 * `value`); keep the last one while a preset is chosen so it can be re-picked.
	 */
	color: string | null;
	/** Optional rendered colour for the swatch dot (for example, a scheme-adapted accent). */
	displayColor?: string | null;
	/** Seed for the colour picker before any custom colour exists. */
	defaultColor?: string;
	label?: string;
	qaId?: string;
};

type ColorSwatchPickerProps = Omit<
	ComponentProps<typeof ToggleGroup>,
	"value" | "defaultValue" | "onValueChange" | "multiple" | "children"
> & {
	swatches: readonly ColorSwatch[];
	value: string | null;
	onValueChange: (value: string) => void;
	/** Adds a swatch that opens a custom colour picker popover. */
	custom?: CustomColorOption;
};

/** Toggle value for the custom swatch before a custom colour exists. */
const UNSET_CUSTOM_VALUE = "custom:unset";
const DEFAULT_PICKER_HEX = "#3B82F6";
const DRAG_THROTTLE_MS = 50;
const SPECTRUM_RING =
	"conic-gradient(from 215deg, #fb7185, #fbbf24, #34d399, #38bdf8, #818cf8, #e879f9, #fb7185)";
const SPECTRUM_ORB = `radial-gradient(circle at 50% 50%, rgb(255 255 255 / 0.68) 0%, rgb(255 255 255 / 0.18) 36%, transparent 68%), ${SPECTRUM_RING}`;
const HUE_GRADIENT =
	"linear-gradient(to right, #ff0000 0%, #ffff00 17%, #00ff00 33%, #00ffff 50%, #0000ff 67%, #ff00ff 83%, #ff0000 100%)";

type HsvColor = { h: number; s: number; v: number };
type EyeDropperConstructor = new () => { open(): Promise<{ sRGBHex: string }> };

function clamp(value: number, min: number, max: number): number {
	return Math.min(max, Math.max(min, value));
}

function parseHex(raw: string, allowShort = false): string | null {
	const cleaned = raw.trim().replace(/^#/, "");
	if (/^[0-9a-f]{6}$/i.test(cleaned)) return `#${cleaned.toUpperCase()}`;
	if (allowShort && /^[0-9a-f]{3}$/i.test(cleaned)) {
		const expanded = cleaned
			.split("")
			.map((ch) => `${ch}${ch}`)
			.join("");
		return `#${expanded.toUpperCase()}`;
	}
	return null;
}

function hexToHsv(hex: string): HsvColor {
	const parsed = parseHex(hex) ?? DEFAULT_PICKER_HEX;
	const r = Number.parseInt(parsed.slice(1, 3), 16) / 255;
	const g = Number.parseInt(parsed.slice(3, 5), 16) / 255;
	const b = Number.parseInt(parsed.slice(5, 7), 16) / 255;
	const max = Math.max(r, g, b);
	const min = Math.min(r, g, b);
	const delta = max - min;
	let h = 0;
	if (delta !== 0) {
		if (max === r) h = ((g - b) / delta + (g < b ? 6 : 0)) * 60;
		else if (max === g) h = ((b - r) / delta + 2) * 60;
		else h = ((r - g) / delta + 4) * 60;
	}
	return { h, s: max === 0 ? 0 : delta / max, v: max };
}

function hsvToHex({ h, s, v }: HsvColor): string {
	const c = v * s;
	const sector = (((h % 360) + 360) % 360) / 60;
	const x = c * (1 - Math.abs((sector % 2) - 1));
	const m = v - c;
	let r = 0;
	let g = 0;
	let b = 0;
	if (sector < 1) [r, g, b] = [c, x, 0];
	else if (sector < 2) [r, g, b] = [x, c, 0];
	else if (sector < 3) [r, g, b] = [0, c, x];
	else if (sector < 4) [r, g, b] = [0, x, c];
	else if (sector < 5) [r, g, b] = [x, 0, c];
	else [r, g, b] = [c, 0, x];
	const channel = (value: number) =>
		Math.round((value + m) * 255)
			.toString(16)
			.padStart(2, "0");
	return `#${channel(r)}${channel(g)}${channel(b)}`.toUpperCase();
}

function Swatch({ color }: { color?: string }) {
	return (
		<span
			aria-hidden="true"
			className="border-foreground/15 flex size-4 items-center justify-center rounded-full border"
			style={color ? { backgroundColor: color } : undefined}
		/>
	);
}

function CustomSwatch({ color }: { color: string | undefined }) {
	if (!color) {
		return (
			<span
				aria-hidden="true"
				className="ring-foreground/15 flex size-4 items-center justify-center rounded-full ring-1 ring-inset"
				style={{ background: SPECTRUM_ORB }}
			/>
		);
	}
	return (
		<span
			aria-hidden="true"
			className="flex size-[18px] items-center justify-center rounded-full p-[2px]"
			style={{ background: SPECTRUM_RING }}
		>
			<span className="bg-background flex size-full items-center justify-center rounded-full p-[1.5px]">
				<span
					className="ring-foreground/10 size-full rounded-full ring-1 ring-inset"
					style={{ backgroundColor: color }}
				/>
			</span>
		</span>
	);
}

function SwatchTooltip({ label, children }: { label: string; children: React.ReactElement }) {
	return (
		<Tooltip>
			<TooltipTrigger render={children} />
			<TooltipContent>{label}</TooltipContent>
		</Tooltip>
	);
}

function CustomColorEditor({
	color,
	active,
	onChange,
}: {
	color: string;
	active: boolean;
	onChange: (hex: string) => void;
}) {
	const normalizedProp = parseHex(color) ?? DEFAULT_PICKER_HEX;
	const [hsv, setHsv] = useState<HsvColor>(() => hexToHsv(normalizedProp));
	const [hexDraft, setHexDraft] = useState(normalizedProp);
	const [lastProp, setLastProp] = useState(normalizedProp);
	const [isDragging, setIsDragging] = useState(false);
	const areaRef = useRef<HTMLDivElement>(null);
	const hueRef = useRef<HTMLDivElement>(null);
	const throttleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const pendingHexRef = useRef<string | null>(null);
	const lastEmittedRef = useRef<string | null>(active ? normalizedProp : null);
	const onChangeRef = useRef(onChange);

	useEffect(() => {
		onChangeRef.current = onChange;
	}, [onChange]);

	useEffect(() => {
		if (!isDragging) {
			lastEmittedRef.current = active ? normalizedProp : null;
		}
	}, [active, isDragging, normalizedProp]);

	useEffect(() => {
		return () => {
			if (throttleTimerRef.current !== null) {
				clearTimeout(throttleTimerRef.current);
				throttleTimerRef.current = null;
			}
		};
	}, []);

	if (!isDragging && normalizedProp !== lastProp) {
		setLastProp(normalizedProp);
		setHexDraft(normalizedProp);
		if (hsvToHex(hsv) !== normalizedProp) {
			const next = hexToHsv(normalizedProp);
			// Keep the current hue when moving onto black, white, or neutral grey.
			setHsv(next.s === 0 || next.v === 0 ? { ...next, h: hsv.h } : next);
		}
	}

	const liveHex = hsvToHex(hsv);
	const eyeDropper = (globalThis as { EyeDropper?: EyeDropperConstructor }).EyeDropper;

	const emitNow = (hex: string) => {
		if (hex !== lastEmittedRef.current) {
			lastEmittedRef.current = hex;
			onChangeRef.current(hex);
		}
	};

	const flushPending = () => {
		if (throttleTimerRef.current !== null) {
			clearTimeout(throttleTimerRef.current);
			throttleTimerRef.current = null;
		}
		const queued = pendingHexRef.current;
		pendingHexRef.current = null;
		if (queued !== null) emitNow(queued);
	};

	const scheduleEmit = (hex: string) => {
		if (throttleTimerRef.current !== null) {
			pendingHexRef.current = hex;
			return;
		}
		emitNow(hex);
		throttleTimerRef.current = setTimeout(() => {
			throttleTimerRef.current = null;
			const queued = pendingHexRef.current;
			pendingHexRef.current = null;
			if (queued !== null) emitNow(queued);
		}, DRAG_THROTTLE_MS);
	};

	const commitHsv = (next: HsvColor, throttle = false) => {
		setHsv(next);
		const hex = hsvToHex(next);
		setHexDraft(hex);
		if (throttle) scheduleEmit(hex);
		else emitNow(hex);
	};

	const updateAreaFromPoint = (clientX: number, clientY: number, throttle: boolean) => {
		const rect = areaRef.current?.getBoundingClientRect();
		if (!rect || rect.width === 0 || rect.height === 0) return;
		const s = clamp((clientX - rect.left) / rect.width, 0, 1);
		const v = clamp(1 - (clientY - rect.top) / rect.height, 0, 1);
		commitHsv({ h: hsv.h, s, v }, throttle);
	};

	const updateHueFromPoint = (clientX: number, throttle: boolean) => {
		const rect = hueRef.current?.getBoundingClientRect();
		if (!rect || rect.width === 0) return;
		const ratio = clamp((clientX - rect.left) / rect.width, 0, 1);
		commitHsv({ h: ratio * 359.99, s: hsv.s, v: hsv.v }, throttle);
	};

	const finishDrag = () => {
		flushPending();
		setIsDragging(false);
	};

	const onAreaPointerDown = (event: PointerEvent<HTMLDivElement>) => {
		event.currentTarget.setPointerCapture(event.pointerId);
		setIsDragging(true);
		updateAreaFromPoint(event.clientX, event.clientY, true);
	};

	const onAreaPointerMove = (event: PointerEvent<HTMLDivElement>) => {
		if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
		updateAreaFromPoint(event.clientX, event.clientY, true);
	};

	const onHuePointerDown = (event: PointerEvent<HTMLDivElement>) => {
		event.currentTarget.setPointerCapture(event.pointerId);
		setIsDragging(true);
		updateHueFromPoint(event.clientX, true);
	};

	const onHuePointerMove = (event: PointerEvent<HTMLDivElement>) => {
		if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
		updateHueFromPoint(event.clientX, true);
	};

	const onAreaKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
		const step = event.shiftKey ? 0.1 : 0.02;
		if (event.key === "ArrowRight") {
			event.preventDefault();
			commitHsv({ ...hsv, s: clamp(hsv.s + step, 0, 1) });
		} else if (event.key === "ArrowLeft") {
			event.preventDefault();
			commitHsv({ ...hsv, s: clamp(hsv.s - step, 0, 1) });
		} else if (event.key === "ArrowUp") {
			event.preventDefault();
			commitHsv({ ...hsv, v: clamp(hsv.v + step, 0, 1) });
		} else if (event.key === "ArrowDown") {
			event.preventDefault();
			commitHsv({ ...hsv, v: clamp(hsv.v - step, 0, 1) });
		}
	};

	const onHueKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
		const step = event.shiftKey ? 15 : 3;
		if (event.key === "ArrowRight" || event.key === "ArrowUp") {
			event.preventDefault();
			commitHsv({ ...hsv, h: (hsv.h + step) % 360 });
		} else if (event.key === "ArrowLeft" || event.key === "ArrowDown") {
			event.preventDefault();
			commitHsv({ ...hsv, h: (hsv.h - step + 360) % 360 });
		}
	};

	const commitHexDraft = (allowShort: boolean) => {
		const parsed = parseHex(hexDraft, allowShort);
		if (!parsed) {
			setHexDraft(liveHex);
			return;
		}
		const next = hexToHsv(parsed);
		setHsv(next.s === 0 || next.v === 0 ? { ...next, h: hsv.h } : next);
		setHexDraft(parsed);
		emitNow(parsed);
	};

	const pickFromScreen = async () => {
		if (!eyeDropper) return;
		try {
			const { sRGBHex } = await new eyeDropper().open();
			const parsed = parseHex(sRGBHex);
			if (!parsed) return;
			const next = hexToHsv(parsed);
			setHsv(next);
			setHexDraft(parsed);
			emitNow(parsed);
		} catch {
			// User cancelled the screen eyedropper.
		}
	};

	return (
		<div className="flex flex-col gap-3">
			<div
				ref={areaRef}
				role="slider"
				tabIndex={0}
				aria-label="Color saturation and brightness"
				aria-valuemin={0}
				aria-valuemax={100}
				aria-valuenow={Math.round(hsv.s * 100)}
				aria-valuetext={`Saturation ${Math.round(hsv.s * 100)}%, brightness ${Math.round(hsv.v * 100)}%`}
				data-qa-id="color-picker-saturation"
				onPointerDown={onAreaPointerDown}
				onPointerMove={onAreaPointerMove}
				onPointerUp={finishDrag}
				onPointerCancel={finishDrag}
				onLostPointerCapture={finishDrag}
				onKeyDown={onAreaKeyDown}
				className="ring-foreground/10 focus-visible:ring-ring relative h-36 w-full cursor-crosshair touch-none overflow-hidden rounded-lg ring-1 outline-none select-none ring-inset focus-visible:ring-2"
				style={{
					backgroundColor: `hsl(${hsv.h} 100% 50%)`,
					backgroundImage:
						"linear-gradient(to top, #000000, transparent), linear-gradient(to right, #ffffff, transparent)",
				}}
			>
				<span
					aria-hidden="true"
					className="pointer-events-none absolute size-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow-[0_0_0_1px_rgba(0,0,0,0.35),0_1px_3px_rgba(0,0,0,0.4)]"
					style={{
						left: `${hsv.s * 100}%`,
						top: `${(1 - hsv.v) * 100}%`,
						backgroundColor: liveHex,
					}}
				/>
			</div>
			<div
				ref={hueRef}
				role="slider"
				tabIndex={0}
				aria-label="Hue"
				aria-valuemin={0}
				aria-valuemax={360}
				aria-valuenow={Math.round(hsv.h)}
				data-qa-id="color-picker-hue"
				onPointerDown={onHuePointerDown}
				onPointerMove={onHuePointerMove}
				onPointerUp={finishDrag}
				onPointerCancel={finishDrag}
				onLostPointerCapture={finishDrag}
				onKeyDown={onHueKeyDown}
				className="ring-foreground/10 focus-visible:ring-ring relative h-3 w-full cursor-pointer touch-none rounded-full ring-1 outline-none select-none ring-inset focus-visible:ring-2"
				style={{ background: HUE_GRADIENT }}
			>
				<span
					aria-hidden="true"
					className="pointer-events-none absolute top-1/2 size-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow-[0_0_0_1px_rgba(0,0,0,0.35),0_1px_3px_rgba(0,0,0,0.4)]"
					style={{
						left: `${(hsv.h / 360) * 100}%`,
						backgroundColor: `hsl(${hsv.h} 100% 50%)`,
					}}
				/>
			</div>
			<div className="flex items-center gap-2">
				<span
					aria-hidden="true"
					className="border-foreground/15 size-7 shrink-0 rounded-md border"
					style={{ backgroundColor: liveHex }}
				/>
				<Input
					aria-label="Hex color"
					data-qa-id="color-picker-hex"
					value={hexDraft}
					spellCheck={false}
					autoComplete="off"
					className="bg-foreground/5 dark:bg-foreground/5 h-7 border-transparent font-mono text-xs uppercase focus-visible:border-transparent"
					onChange={(event) => {
						const raw = event.target.value;
						setHexDraft(raw);
						const parsed = parseHex(raw, false);
						if (parsed) {
							const next = hexToHsv(parsed);
							setHsv(next.s === 0 || next.v === 0 ? { ...next, h: hsv.h } : next);
							emitNow(parsed);
						}
					}}
					onBlur={() => commitHexDraft(true)}
					onKeyDown={(event) => {
						if (event.key === "Enter") commitHexDraft(true);
					}}
				/>
				{eyeDropper ? (
					<Button
						type="button"
						variant="ghost"
						size="icon-sm"
						className="bg-foreground/5 hover:bg-foreground/10 size-7 shrink-0"
						aria-label="Pick color from screen"
						onClick={() => void pickFromScreen()}
					>
						<PipetteIcon />
					</Button>
				) : null}
			</div>
		</div>
	);
}

/**
 * Single-choice colour picker on stock `ToggleGroup` (the Appearance accent
 * style): one swatch per colour, optional text options, and an optional
 * custom swatch that opens a colour picker popover. A pressed item can't
 * be un-pressed, so there is always a selection once one is made.
 */
function ColorSwatchPicker({
	swatches,
	value,
	onValueChange,
	custom,
	disabled,
	className,
	...props
}: ColorSwatchPickerProps) {
	const [pickerOpen, setPickerOpen] = useState(false);
	const customValue = custom?.color ?? UNSET_CUSTOM_VALUE;
	const customLabel = custom?.label ?? "Custom color";
	const customHexLabel = custom?.color ? custom.color.toUpperCase() : null;
	const customTooltip = customHexLabel ? `${customLabel} (${customHexLabel})` : customLabel;
	const customDotColor = custom?.displayColor ?? custom?.color ?? undefined;

	return (
		<ToggleGroup
			value={value ? [value] : []}
			onValueChange={([next]) => {
				if (next && next !== UNSET_CUSTOM_VALUE) onValueChange(next);
			}}
			disabled={disabled}
			spacing={1}
			className={cn("flex-wrap", className)}
			{...props}
		>
			{swatches.map((swatch) => {
				const item = (
					<ToggleGroupItem
						key={swatch.value}
						value={swatch.value}
						aria-label={swatch.label}
						{...(swatch.qaId ? { "data-qa-id": swatch.qaId } : {})}
					>
						{swatch.color ? <Swatch color={swatch.color} /> : swatch.label}
					</ToggleGroupItem>
				);
				return swatch.color ? (
					<SwatchTooltip key={swatch.value} label={swatch.label}>
						{item}
					</SwatchTooltip>
				) : (
					item
				);
			})}
			{custom ? (
				<Popover open={pickerOpen} onOpenChange={setPickerOpen}>
					<SwatchTooltip label={customTooltip}>
						<PopoverTrigger
							disabled={disabled}
							render={
								<ToggleGroupItem
									value={customValue}
									aria-label={customHexLabel ? `${customLabel} ${customHexLabel}` : customLabel}
									{...(custom.qaId ? { "data-qa-id": custom.qaId } : {})}
								>
									<CustomSwatch color={customDotColor} />
								</ToggleGroupItem>
							}
						/>
					</SwatchTooltip>
					<PopoverContent
						align="end"
						sideOffset={8}
						className="w-60 p-3"
						data-qa-id="color-picker-popover"
					>
						<CustomColorEditor
							color={custom.color ?? custom.defaultColor ?? DEFAULT_PICKER_HEX}
							active={custom.color !== null && value === custom.color}
							onChange={onValueChange}
						/>
					</PopoverContent>
				</Popover>
			) : null}
		</ToggleGroup>
	);
}

export { ColorSwatchPicker };
export type { ColorSwatch, ColorSwatchPickerProps, CustomColorOption };
