import { useId, useState } from "react";
import { Radio as RadioPrimitive } from "@base-ui/react/radio";
import { MonitorIcon, MoonIcon, RotateCcwIcon, SunIcon, type LucideIcon } from "lucide-react";

import {
	ACCENTS,
	APP_THEMES,
	getThemeVariant,
	isCustomAccent,
	resolveAccentColor,
} from "@kilo-desktop/ui/themes/app-themes";
import {
	DEFAULT_TEXT_SIZES,
	TEXT_SIZE_RANGE,
	type TextSizeTarget,
	type ThemeSource,
} from "@kilo-desktop/ui/themes/theme-tokens";
import {
	SettingsPageHeader,
	SettingsSection,
	SettingsTarget,
	useSettingsTarget,
} from "@kilo-desktop/ui/components/settings-page-header";
import { Button } from "@kilo-desktop/ui/components/button";
import { MarkdownContent } from "@kilo-desktop/ui/components/markdown-content";
import { SUMMARY_CARD_SURFACE, SummaryCard } from "@kilo-desktop/ui/components/summary-card";
import { RadioGroup } from "@kilo-desktop/ui/components/radio-group";
import { Slider } from "@kilo-desktop/ui/components/slider";
import { Switch } from "@kilo-desktop/ui/components/switch";
import {
	Select,
	SelectContent,
	SelectGroup,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@kilo-desktop/ui/components/select";
import { ColorSwatchPicker } from "@kilo-desktop/ui/components/color-swatch-picker";
import { cn } from "@kilo-desktop/ui/lib/utils";

import { useAppearance } from "./appearance";

const THEME_OPTIONS = [
	{ value: "light", label: "Light", Icon: SunIcon },
	{ value: "dark", label: "Dark", Icon: MoonIcon },
	{ value: "system", label: "System", Icon: MonitorIcon },
] as const satisfies ReadonlyArray<{
	value: ThemeSource;
	label: string;
	Icon: LucideIcon;
}>;

/** Appearance settings: theme, colour theme and accent, sidebar glass and text sizes. */
export function AppearanceSettings() {
	const {
		source,
		resolved,
		setSource,
		sidebarVibrancy,
		setSidebarVibrancy,
		appTheme,
		setAppTheme,
	} = useAppearance();
	const themeTarget = useSettingsTarget("kilo.shell/theme");
	const customAccent = isCustomAccent(appTheme.accentId) ? appTheme.accentId : null;
	const [lastCustom, setLastCustom] = useState(customAccent);
	if (customAccent !== null && customAccent !== lastCustom) setLastCustom(customAccent);

	return (
		<div className="flex min-w-0 flex-col gap-6" data-qa-id="appearance-settings">
			<SettingsPageHeader />
			<RadioGroup
				aria-label="Theme"
				value={source}
				onValueChange={(value) => setSource(value as ThemeSource)}
				className="grid grid-cols-3 gap-4"
				{...themeTarget}
				data-qa-id="appearance-theme"
			>
				{THEME_OPTIONS.map(({ value, label, Icon }) => (
					<RadioPrimitive.Root
						key={value}
						value={value}
						data-qa-id={`appearance-theme-${value}`}
						className="group flex cursor-default flex-col items-center gap-2.5 outline-none"
					>
						<div
							data-qa-id={`appearance-theme-${value}-preview`}
							className="group-hover:ring-foreground/30 group-focus-visible:ring-ring group-data-checked:ring-ring aspect-[16/10] w-full overflow-hidden rounded-xl ring-offset-[var(--settings-surface,var(--card))] transition-shadow duration-150 group-hover:ring-2 group-hover:ring-offset-3 group-focus-visible:ring-2 group-focus-visible:ring-offset-3 group-data-checked:ring-2 group-data-checked:ring-offset-3 motion-reduce:transition-none"
						>
							<ThemePreview source={value} />
						</div>
						<span className="text-muted-foreground group-hover:text-foreground group-data-checked:text-foreground flex items-center gap-1.5 text-xs font-medium transition-colors">
							<Icon aria-hidden="true" className="size-3.5" />
							{label}
						</span>
					</RadioPrimitive.Root>
				))}
			</RadioGroup>
			<section className={SUMMARY_CARD_SURFACE}>
				<SettingsTarget setting="kilo.shell/color-theme">
					<SummaryCard.Row>
						<SummaryCard.Content>
							<SummaryCard.Title>
								<label htmlFor="color-theme">Color theme</label>
							</SummaryCard.Title>
							<SummaryCard.Description>
								One palette for the app, terminal, and code.
							</SummaryCard.Description>
						</SummaryCard.Content>
						<SummaryCard.Actions>
							<Select
								value={appTheme.themeId}
								items={APP_THEMES.map((theme) => ({ value: theme.id, label: theme.name }))}
								onValueChange={(themeId) => {
									if (themeId) setAppTheme({ ...appTheme, themeId });
								}}
							>
								<SelectTrigger
									id="color-theme"
									variant="secondary"
									aria-label="Color theme"
									className="w-52"
									data-qa-id="appearance-color-theme"
								>
									<ThemeSwatch themeId={appTheme.themeId} scheme={resolved} />
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									<SelectGroup>
										{APP_THEMES.map((theme) => (
											<SelectItem
												key={theme.id}
												value={theme.id}
												data-qa-id={`appearance-color-theme-${theme.id}`}
											>
												<ThemeSwatch themeId={theme.id} scheme={resolved} />
												{theme.name}
											</SelectItem>
										))}
									</SelectGroup>
								</SelectContent>
							</Select>
						</SummaryCard.Actions>
					</SummaryCard.Row>
				</SettingsTarget>
				<SettingsTarget setting="kilo.shell/accent-color">
					<SummaryCard.Row>
						<SummaryCard.Content>
							<SummaryCard.Title id="accent-label">Accent color</SummaryCard.Title>
							<SummaryCard.Description>
								Use the theme's accent or choose your own.
							</SummaryCard.Description>
						</SummaryCard.Content>
						<SummaryCard.Actions>
							<ColorSwatchPicker
								aria-labelledby="accent-label"
								value={appTheme.accentId}
								onValueChange={(accentId) => setAppTheme({ ...appTheme, accentId })}
								swatches={ACCENTS.map((accent) => ({
									value: accent.id,
									label: accent.name,
									...(accent.id === "theme" ? {} : { color: accent[resolved].color }),
									qaId: `appearance-accent-${accent.id}`,
								}))}
								custom={{
									color: lastCustom,
									displayColor: lastCustom
										? (resolveAccentColor(lastCustom, resolved) ?? lastCustom)
										: null,
									defaultColor: "#3b82f6",
									label: "Custom color",
									qaId: "appearance-custom-accent",
								}}
							/>
						</SummaryCard.Actions>
					</SummaryCard.Row>
				</SettingsTarget>
				<SettingsTarget setting="kilo.shell/sidebar-vibrancy">
					<SummaryCard.Row>
						<SummaryCard.Content>
							<SummaryCard.Title>
								<label htmlFor="sidebar-vibrancy">Sidebar vibrancy</label>
							</SummaryCard.Title>
							<SummaryCard.Description>
								Show a translucent sidebar background.
							</SummaryCard.Description>
						</SummaryCard.Content>
						<SummaryCard.Actions>
							<Switch
								id="sidebar-vibrancy"
								data-qa-id="appearance-sidebar-vibrancy"
								checked={sidebarVibrancy}
								onCheckedChange={setSidebarVibrancy}
							/>
						</SummaryCard.Actions>
					</SummaryCard.Row>
				</SettingsTarget>
			</section>
			<SettingsSection title="Text size" headingId="appearance-text-heading">
				<section className={SUMMARY_CARD_SURFACE}>
					<SettingsTarget setting="kilo.shell/interface-text-size">
						<TextSizeRow
							target="ui"
							title="Interface"
							accessibleTitle="Interface text size"
							description="Sidebar, menus, and settings."
						/>
					</SettingsTarget>
					<SettingsTarget setting="kilo.shell/chat-text-size">
						<TextSizeRow
							target="chat"
							title="Chat"
							accessibleTitle="Chat text size"
							description="Messages, the composer, and tool output."
						/>
					</SettingsTarget>
					<ChatTextPreview />
				</section>
			</SettingsSection>
		</div>
	);
}

function TextSizeRow({
	target,
	title,
	accessibleTitle,
	description,
}: {
	target: TextSizeTarget;
	title: string;
	accessibleTitle: string;
	description: string;
}) {
	const { textSizes, setTextSize } = useAppearance();
	const labelId = useId();
	const value = textSizes[target];
	const isDefault = value === DEFAULT_TEXT_SIZES[target];
	return (
		<SummaryCard.Row>
			<SummaryCard.Content>
				<SummaryCard.Title>{title}</SummaryCard.Title>
				<SummaryCard.Description>{description}</SummaryCard.Description>
			</SummaryCard.Content>
			<SummaryCard.Actions className="gap-2.5">
				<span id={labelId} className="sr-only">
					{accessibleTitle}
				</span>
				<Button
					type="button"
					variant="secondary"
					size="icon-xs"
					aria-label={`Reset ${accessibleTitle.toLowerCase()}`}
					className={cn(isDefault && "invisible")}
					onClick={() => setTextSize(target, DEFAULT_TEXT_SIZES[target])}
				>
					<RotateCcwIcon />
				</Button>
				<span
					aria-hidden="true"
					className="text-muted-foreground/70 text-[10px] leading-none font-medium"
				>
					A
				</span>
				{/* The stock Slider is w-full, which collapses in a shrink-0 slot. Base UI forwards aria-labelledby (not aria-label) to the range input. */}
				<div className="w-32">
					<Slider
						aria-labelledby={labelId}
						value={value}
						min={TEXT_SIZE_RANGE.min}
						max={TEXT_SIZE_RANGE.max}
						onValueChange={(next) => setTextSize(target, next as number)}
					/>
				</div>
				<span aria-hidden="true" className="text-muted-foreground text-sm leading-none font-medium">
					A
				</span>
				<span
					className={cn(
						"w-9 text-right text-xs font-medium tabular-nums",
						isDefault ? "text-muted-foreground" : "text-foreground",
					)}
					data-qa-id={`appearance-${target}-text-size-value`}
				>
					{value}px
				</span>
			</SummaryCard.Actions>
		</SummaryCard.Row>
	);
}

const CHAT_PREVIEW_PROMPT = "How do I rename this branch?";
const CHAT_PREVIEW_REPLY =
	"Run `git branch -m new-name` in your terminal. Push with `-u` if the old branch is already on origin.";

/** Mirrors the chat thread (`messages.tsx`, ChatPaneHost); keep direct `<p>` child for chat-size e2e checks. */
function ChatTextPreview() {
	return (
		<div
			className="flex flex-col gap-3 bg-[radial-gradient(circle,color-mix(in_oklch,var(--foreground)_6%,transparent)_1px,transparent_1px)] bg-[length:16px_16px] px-6 py-5 [--app-ui-text-size:var(--app-chat-text-size)] [--leading-relaxed:1.5] [--pane-raised:color-mix(in_srgb,var(--color-card)_50%,var(--color-accent))]"
			data-qa-id="appearance-chat-text-preview"
		>
			<p className="text-foreground bg-pane-raised max-w-[80%] self-end rounded-xl px-4 py-2 text-sm">
				{CHAT_PREVIEW_PROMPT}
			</p>
			<MarkdownContent
				text={CHAT_PREVIEW_REPLY}
				className="text-foreground pr-8 leading-relaxed [&_.aui-md-p]:my-0"
			/>
		</div>
	);
}

function ThemeSwatch({ themeId, scheme }: { themeId: string; scheme: "light" | "dark" }) {
	const { tokens } = getThemeVariant(themeId, scheme);
	const { background, foreground } = tokens;
	const kilo = themeId === "kilo";
	// Kilo's primary is mono; its identity hue lives in the brand role (literal only for Kilo).
	const accent = kilo ? tokens["primary-brand"]! : tokens.primary;
	// Yellow text is unreadable on white: Kilo light keeps ink text and carries the yellow in an underline bar.
	const kiloLight = kilo && scheme === "light";
	return (
		<span
			aria-hidden="true"
			className="relative inline-flex size-5 shrink-0 items-center justify-center self-center overflow-hidden rounded-[5px] text-[10px] leading-none font-medium"
			style={{
				background,
				color: kiloLight ? foreground : accent,
			}}
		>
			Aa
			{kiloLight ? (
				<span className="absolute inset-x-0 bottom-0 h-0.5" style={{ background: accent }} />
			) : null}
		</span>
	);
}

function ThemePreview({ source }: { source: ThemeSource }) {
	switch (source) {
		case "system":
			return (
				<div className="relative h-full w-full overflow-hidden">
					{/* Clip both halves so the bright light layer cannot bleed past the dark rounded edges. */}
					<div
						className="absolute inset-0"
						style={{ clipPath: "polygon(0 0, 56.5% 0, 44.5% 100%, 0 100%)" }}
					>
						<DesktopBackdrop scheme="light" />
					</div>
					<div
						className="absolute inset-0"
						style={{ clipPath: "polygon(56% 0, 100% 0, 100% 100%, 44% 100%)" }}
					>
						<DesktopBackdrop scheme="dark" />
					</div>
				</div>
			);
		case "light":
			return <DesktopBackdrop scheme="light" />;
		case "dark":
			return <DesktopBackdrop scheme="dark" />;
		default: {
			const exhaustive: never = source;
			return exhaustive;
		}
	}
}

const WINDOW_PALETTE = {
	light: {
		line: "rgb(0 0 0 / 0.18)",
		muted: "rgb(0 0 0 / 0.09)",
		bubble: "rgb(0 0 0 / 0.055)",
		active: "rgb(0 0 0 / 0.075)",
		shadow: "0 12px 24px rgb(0 0 0 / 0.22), 0 2px 6px rgb(0 0 0 / 0.12)",
	},
	dark: {
		line: "rgb(255 255 255 / 0.22)",
		muted: "rgb(255 255 255 / 0.095)",
		bubble: "rgb(255 255 255 / 0.075)",
		active: "rgb(255 255 255 / 0.085)",
		shadow: "0 14px 28px rgb(0 0 0 / 0.55), 0 3px 8px rgb(0 0 0 / 0.35)",
	},
} as const;

function resolvePreviewAccent(
	themeId: string,
	accentId: string,
	scheme: "light" | "dark",
	tokens: Record<string, string>,
): string {
	return (
		resolveAccentColor(accentId, scheme) ??
		(themeId === "kilo" ? (tokens["primary-brand"] ?? tokens.primary!) : tokens.primary!)
	);
}

function DesktopBackdrop({ scheme }: { scheme: "light" | "dark" }) {
	const { appTheme } = useAppearance();
	const { tokens } = getThemeVariant(appTheme.themeId, scheme);
	const accent = resolvePreviewAccent(appTheme.themeId, appTheme.accentId, scheme, tokens);

	// Layered abstract wallpaper subtly tinted by the active theme and accent.
	const wallpaper =
		scheme === "light"
			? [
					`radial-gradient(ellipse 90% 80% at 15% 15%, color-mix(in srgb, ${accent} 34%, #dbeafe), transparent 65%)`,
					"radial-gradient(ellipse 80% 75% at 88% 82%, #bfdbfe, transparent 62%)",
					"radial-gradient(ellipse 65% 60% at 82% 14%, #e0e7ff, transparent 58%)",
					"linear-gradient(135deg, #cbd5e1 0%, #93c5fd 52%, #a5b4fc 100%)",
				].join(", ")
			: [
					`radial-gradient(ellipse 85% 75% at 18% 12%, color-mix(in srgb, ${accent} 28%, #1e3a8a), transparent 64%)`,
					"radial-gradient(ellipse 80% 70% at 86% 88%, #1e3a5f, transparent 60%)",
					"radial-gradient(ellipse 60% 55% at 80% 18%, #172554, transparent 55%)",
					"linear-gradient(135deg, #0b1220 0%, #0f213d 52%, #131c31 100%)",
				].join(", ");

	return (
		<div
			className="relative flex h-full w-full items-center justify-center p-4"
			style={{ background: wallpaper }}
		>
			{/* Soft diagonal silk highlight across the wallpaper. */}
			<div
				aria-hidden="true"
				className="pointer-events-none absolute inset-0"
				style={{
					background:
						scheme === "light"
							? "linear-gradient(118deg, transparent 36%, rgb(255 255 255 / 0.28) 49%, transparent 66%)"
							: "linear-gradient(118deg, transparent 36%, rgb(255 255 255 / 0.06) 49%, transparent 66%)",
				}}
			/>
			<MiniWindow scheme={scheme} accent={accent} />
		</div>
	);
}

function MiniWindow({ scheme, accent }: { scheme: "light" | "dark"; accent: string }) {
	const { appTheme, sidebarVibrancy } = useAppearance();
	const { tokens } = getThemeVariant(appTheme.themeId, scheme);
	const paint = WINDOW_PALETTE[scheme];
	const sidebarBg = sidebarVibrancy
		? `color-mix(in srgb, ${tokens.sidebar} 76%, transparent)`
		: tokens.sidebar;

	return (
		<div
			className="relative flex h-full w-full overflow-hidden rounded-[8px]"
			style={{ background: sidebarBg, boxShadow: paint.shadow }}
		>
			{/* Left sidebar: traffic lights, active session pill, session list, user footer. */}
			<div className="flex w-[31%] flex-col gap-1.5 p-1.5">
				<div className="flex items-center justify-between px-0.5 pt-0.5">
					<div className="flex items-center gap-[3px]">
						<span className="size-[4.5px] rounded-full bg-[#ff5f57]" />
						<span className="size-[4.5px] rounded-full bg-[#febc2e]" />
						<span className="size-[4.5px] rounded-full bg-[#28c840]" />
					</div>
					<span className="size-1.5 rounded-[1.5px]" style={{ background: paint.muted }} />
				</div>
				<div className="mt-0.5 flex flex-col gap-1">
					<div
						className="flex h-2.5 w-full items-center gap-1 rounded-[3px] px-1"
						style={{ background: paint.active }}
					>
						<span className="size-1 shrink-0 rounded-full" style={{ background: accent }} />
						<span className="h-[3px] w-[62%] rounded-full" style={{ background: paint.line }} />
					</div>
					<div className="h-[3.5px] w-[74%] rounded-full" style={{ background: paint.muted }} />
					<div className="h-[3.5px] w-[56%] rounded-full" style={{ background: paint.muted }} />
					<div className="h-[3.5px] w-[66%] rounded-full" style={{ background: paint.muted }} />
				</div>
				<div className="mt-auto flex items-center gap-1 px-0.5">
					<span className="size-2 shrink-0 rounded-full" style={{ background: paint.line }} />
					<span className="h-[3px] w-[52%] rounded-full" style={{ background: paint.muted }} />
				</div>
			</div>
			{/* Right main area: subtle top bar + Kilo's borderless inset chat pane. */}
			<div className="flex min-w-0 flex-1 flex-col pt-1.5 pr-1.5 pb-1.5">
				<div className="mb-1 flex items-center justify-between px-1">
					<span className="h-[3.5px] w-8 rounded-full" style={{ background: paint.muted }} />
					<div className="flex items-center gap-1">
						<span className="size-1.5 rounded-full" style={{ background: paint.muted }} />
						<span className="size-1.5 rounded-full" style={{ background: paint.muted }} />
					</div>
				</div>
				<div
					className="flex min-h-0 flex-1 flex-col gap-1.5 rounded-[6px] p-2"
					style={{ background: tokens.card }}
				>
					{/* Right-aligned user prompt bubble. */}
					<div
						className="flex h-2.5 w-[56%] items-center self-end rounded-[4px] px-1.5"
						style={{ background: paint.bubble }}
					>
						<span className="h-[3px] w-[72%] rounded-full" style={{ background: paint.line }} />
					</div>
					{/* Left-aligned assistant reply lines. */}
					<div className="flex flex-col gap-1">
						<div className="h-[3.5px] w-[82%] rounded-full" style={{ background: paint.line }} />
						<div className="h-[3.5px] w-[58%] rounded-full" style={{ background: paint.muted }} />
					</div>
					{/* Floating rounded composer with model chip + live-accent send circle. */}
					<div
						className="mt-auto flex h-4.5 w-full items-center justify-between rounded-[5px] px-1.5"
						style={{ background: tokens.background }}
					>
						<span className="h-[3.5px] w-7 rounded-full" style={{ background: paint.muted }} />
						<span className="size-2 rounded-full" style={{ background: accent }} />
					</div>
				</div>
			</div>
		</div>
	);
}
