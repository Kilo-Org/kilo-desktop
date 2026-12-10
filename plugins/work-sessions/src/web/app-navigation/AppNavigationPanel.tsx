import { useState, type ReactNode } from "react";

import { KernelKeybindings, type KeyboardPlatform } from "@kilo-desktop/kernel";
import { useDomainObject } from "@kilo-desktop/kernel/web";
import { SUMMARY_CARD_SURFACE } from "@kilo-desktop/ui/components/summary-card";
import { Switch } from "@kilo-desktop/ui/components/switch";
import { ToggleGroup, ToggleGroupItem } from "@kilo-desktop/ui/components/toggle-group";
import { cn } from "@kilo-desktop/ui/lib/utils";

import {
	keysLabel,
	modifierKeys,
	planModifierChange,
	planTurnOn,
	type NumberKeySeries,
	type OverridePlan,
	type SeriesModifier,
} from "./number-sets";
import { useNumberKeySeries } from "./use-number-sets";

interface ModifierOption {
	readonly value: SeriesModifier;
	readonly symbol: string;
	readonly name: string;
}

const MAC_OPTIONS: readonly ModifierOption[] = [
	{ value: "meta", symbol: "⌘", name: "Command" },
	{ value: "ctrl", symbol: "⌃", name: "Control" },
	{ value: "alt", symbol: "⌥", name: "Option" },
];

const PC_OPTIONS: readonly ModifierOption[] = [
	{ value: "ctrl", symbol: "", name: "Ctrl" },
	{ value: "alt", symbol: "", name: "Alt" },
];

function optionsFor(platform: KeyboardPlatform): readonly ModifierOption[] {
	return platform === "mac" ? MAC_OPTIONS : PC_OPTIONS;
}

function keyPrefix(modifier: NumberKeySeries["current"], platform: KeyboardPlatform): string {
	if (modifier === "none" || modifier === "custom") return "";
	return keysLabel([...modifierKeys(modifier, platform), ""], platform);
}

type PreviewKind = "tabs" | "sessions";

const ACTIVE_ITEM = "bg-foreground/[0.08]";
const PLACEHOLDER_TEXT = "bg-muted-foreground/25 h-1.5 rounded-full";
const PREVIEW_SLOTS = [1, 2] as const;

// "Ctrl+1" spells the key out, so it needs a wider badge than "⌘1".
const SIZES = {
	mac: { badge: "w-6" },
	pc: { badge: "w-[38px]" },
} as const;

type PreviewSizes = (typeof SIZES)[keyof typeof SIZES];

function KeyBadge({
	prefix,
	slot,
	visible,
	width,
	active,
}: {
	prefix: string;
	slot: number;
	visible: boolean;
	width: string;
	active?: boolean;
}) {
	return (
		<span
			aria-hidden
			className={cn(
				width,
				"inline-flex h-[18px] shrink-0 items-center justify-center gap-px rounded-[4px] text-[10px] leading-none tabular-nums transition-opacity duration-150 motion-reduce:transition-none",
				active
					? "bg-primary text-primary-foreground font-semibold shadow-xs"
					: "bg-foreground/15 text-foreground font-medium",
				visible ? "opacity-100" : "opacity-0",
			)}
		>
			<span className="flex items-center">{prefix}</span>
			<span>{slot}</span>
		</span>
	);
}

function Dots({ vertical }: { vertical?: boolean }) {
	return (
		<span className={cn("flex items-center gap-0.5", vertical && "flex-col")}>
			<span className="bg-muted-foreground/50 size-0.5 rounded-full" />
			<span className="bg-muted-foreground/50 size-0.5 rounded-full" />
			<span className="bg-muted-foreground/50 size-0.5 rounded-full" />
		</span>
	);
}

function PreviewTab({ slot, badge }: { slot: number; badge: ReactNode }) {
	return (
		<span
			className={cn(
				"flex h-5.5 min-w-0 flex-1 items-center gap-1 rounded-[4px] px-1",
				slot === 1 && ACTIVE_ITEM,
			)}
		>
			{badge}
			<span className={cn(PLACEHOLDER_TEXT, "min-w-0 flex-1")} />
		</span>
	);
}

function PreviewSession({ slot, badge }: { slot: number; badge: ReactNode }) {
	return (
		<span
			className={cn("flex h-5 items-center gap-1.5 rounded-[4px] px-1", slot === 1 && ACTIVE_ITEM)}
		>
			<span
				className={cn(
					"size-1.5 shrink-0 rounded-full",
					slot === 1 ? "bg-ring" : "bg-muted-foreground/30",
				)}
			/>
			<span className={cn(PLACEHOLDER_TEXT, "min-w-0 flex-1")} />
			<span className="shrink-0">{badge}</span>
		</span>
	);
}

const PREVIEW_WALLPAPER = [
	"radial-gradient(ellipse 85% 75% at 16% 12%, color-mix(in srgb, var(--primary) 24%, #1e3a8a), transparent 64%)",
	"radial-gradient(ellipse 80% 70% at 86% 88%, #1e3a5f, transparent 60%)",
	"linear-gradient(135deg, #0b1220 0%, #0f213d 52%, #131c31 100%)",
].join(", ");

function NumberKeysPreview({
	kind,
	prefix,
	sizes,
}: {
	kind: PreviewKind;
	prefix: string;
	sizes: PreviewSizes;
}) {
	const on = prefix !== "";
	// Keep the last prefix so a badge fades out whole instead of losing its symbol first.
	const [lastPrefix, setLastPrefix] = useState(prefix);
	if (on && prefix !== lastPrefix) setLastPrefix(prefix);
	const badge = (slot: number) => (
		<KeyBadge
			prefix={lastPrefix}
			slot={slot}
			visible={on}
			width={sizes.badge}
			active={slot === 1}
		/>
	);
	const tabsActive = kind === "tabs";

	return (
		<div
			aria-hidden
			className={cn(
				"relative flex h-34 w-full overflow-hidden rounded-xl p-3 transition-[opacity,filter] duration-150 motion-reduce:transition-none",
				!on && "opacity-45 grayscale-[30%]",
			)}
			style={{ background: PREVIEW_WALLPAPER }}
			data-qa-id={`number-keys-preview-${kind}`}
		>
			<div
				className="pointer-events-none absolute inset-0"
				style={{
					background:
						"linear-gradient(118deg, transparent 36%, rgb(255 255 255 / 0.06) 49%, transparent 66%)",
				}}
			/>
			{/* Both previews share the exact same Kilo Desktop sidebar (38%) + inset pane (62%) shell. */}
			<div className="bg-sidebar relative flex h-full w-full overflow-hidden rounded-[8px] shadow-[0_12px_24px_rgb(0_0_0/0.45),0_2px_6px_rgb(0_0_0/0.25)]">
				<div
					className={cn(
						"flex w-[38%] shrink-0 flex-col gap-1 p-1.5 transition-opacity",
						tabsActive && "opacity-45",
					)}
				>
					<div className="flex items-center gap-[3px] px-1 pt-0.5 pb-0.5">
						<span className="size-[4.5px] rounded-full bg-[#ff5f57]" />
						<span className="size-[4.5px] rounded-full bg-[#febc2e]" />
						<span className="size-[4.5px] rounded-full bg-[#28c840]" />
					</div>
					{tabsActive ? (
						<div className="flex flex-col gap-1.5 px-1 pt-1">
							<span className="bg-muted-foreground/25 h-1.5 w-4/5 rounded-full" />
							<span className="bg-muted-foreground/20 h-1.5 w-3/5 rounded-full" />
							<span className="bg-muted-foreground/15 h-1.5 w-2/3 rounded-full" />
						</div>
					) : (
						<>
							{PREVIEW_SLOTS.map((slot) => (
								<PreviewSession key={slot} slot={slot} badge={badge(slot)} />
							))}
							<span className="flex h-2 justify-end pr-1">
								<span className={cn(sizes.badge, "flex justify-center")}>
									<Dots vertical />
								</span>
							</span>
							<PreviewSession slot={9} badge={badge(9)} />
						</>
					)}
				</div>
				<div
					className={cn(
						"flex min-w-0 flex-1 flex-col py-1.5 pr-1.5 transition-opacity",
						!tabsActive && "opacity-45",
					)}
				>
					<div className="bg-card flex min-h-0 flex-1 flex-col overflow-hidden rounded-[6px]">
						{tabsActive ? (
							<div className="border-border-subtle flex items-center gap-1 border-b px-1.5 py-1">
								{PREVIEW_SLOTS.map((slot) => (
									<PreviewTab key={slot} slot={slot} badge={badge(slot)} />
								))}
								<span className="flex h-5 items-center px-0.5">
									<Dots />
								</span>
								<PreviewTab slot={9} badge={badge(9)} />
							</div>
						) : null}
						<div className="flex flex-1 flex-col justify-center gap-1.5 px-2.5 py-2 opacity-55">
							<span className="bg-foreground/[0.08] h-2.5 w-3/5 self-end rounded-[4px]" />
							<span className="bg-muted-foreground/25 h-1.5 w-4/5 rounded-full" />
							<span className="bg-muted-foreground/15 h-1.5 w-1/2 rounded-full" />
						</div>
					</div>
				</div>
			</div>
		</div>
	);
}

const qaId = (series: NumberKeySeries) => series.definition.id;

function ModifierSegments({
	series,
	platform,
	onChange,
}: {
	series: NumberKeySeries;
	platform: KeyboardPlatform;
	onChange: (modifier: SeriesModifier) => void;
}) {
	const options = optionsFor(platform);
	const value = series.current;
	const picked = value === "none" || value === "custom" ? [] : [value];
	return (
		<ToggleGroup
			aria-label={`Modifier for ${series.definition.title} 1–9`}
			value={picked}
			disabled={value === "none"}
			// A single-select group still lets the pressed item unpress; a series always has a modifier.
			onValueChange={(next) => {
				const option = options.find((candidate) => candidate.value === next[0]);
				if (option) onChange(option.value);
			}}
			className="bg-foreground/[0.04] w-full gap-0.5 rounded-lg p-0.5"
			data-qa-id={`number-keys-${qaId(series)}`}
		>
			{options.map((option) => (
				<ToggleGroupItem
					key={option.value}
					value={option.value}
					className="text-muted-foreground hover:text-foreground data-[pressed]:bg-secondary data-[pressed]:text-foreground h-7 flex-1 rounded-[6px] border-0 text-xs font-medium"
					data-qa-id={`number-keys-${qaId(series)}-${option.value}`}
				>
					{option.symbol ? <span aria-hidden>{option.symbol}</span> : null}
					{option.name}
				</ToggleGroupItem>
			))}
		</ToggleGroup>
	);
}

/**
 * App Navigation: picks the modifier each "go to item 1–9" series jumps with
 * (⌘ for tabs, ⌃ for sessions). A pick rewrites the series' per-slot
 * overrides, so the list below and the ⌘/ list follow it.
 */
export function AppNavigationPanel() {
	const keybindings = useDomainObject(KernelKeybindings);
	const { series, platform } = useNumberKeySeries();
	if (series.length === 0) return null;

	// One update, so the previews never see a half-moved series (or a half-done swap).
	const apply = (plan: OverridePlan) => {
		const set: Record<string, string | null> = {};
		const reset: string[] = [];
		for (const [command, chord] of Object.entries(plan)) {
			if (chord === undefined) reset.push(command);
			else set[command] = chord;
		}
		void keybindings?.methods.update({ set, reset });
	};
	const choices = optionsFor(platform).map((option) => option.value);
	const toggle = (entry: NumberKeySeries, on: boolean) =>
		apply(
			on
				? planTurnOn(series, entry.definition.id, choices)
				: planModifierChange(series, entry.definition.id, "none", choices),
		);

	return (
		<section
			aria-label="Number shortcuts"
			className="flex min-w-0 flex-col"
			data-qa-id="number-keys-settings"
		>
			<div
				className={cn(
					SUMMARY_CARD_SURFACE,
					"grid grid-cols-1 divide-y sm:grid-cols-2 sm:divide-x sm:divide-y-0",
				)}
			>
				{series.map((entry) => {
					const titleId = `number-keys-${qaId(entry)}-title`;
					return (
						<section
							key={entry.definition.id}
							aria-labelledby={titleId}
							className="flex min-w-0 flex-col gap-3 p-4"
							data-qa-id={`number-keys-card-${qaId(entry)}`}
						>
							<label className="flex cursor-pointer items-center justify-between gap-3 px-0.5">
								<span id={titleId} className="text-sm font-medium">
									{entry.definition.title}
								</span>
								<Switch
									checked={entry.current !== "none"}
									onCheckedChange={(on) => toggle(entry, on)}
									aria-label={`Enable ${entry.definition.title} 1–9`}
									data-qa-id={`number-keys-toggle-${qaId(entry)}`}
								/>
							</label>
							<NumberKeysPreview
								kind={entry.definition.id === "sessions" ? "sessions" : "tabs"}
								prefix={keyPrefix(entry.current, platform)}
								sizes={SIZES[platform === "mac" ? "mac" : "pc"]}
							/>
							<ModifierSegments
								series={entry}
								platform={platform}
								onChange={(modifier) =>
									apply(planModifierChange(series, entry.definition.id, modifier, choices))
								}
							/>
						</section>
					);
				})}
			</div>
		</section>
	);
}
