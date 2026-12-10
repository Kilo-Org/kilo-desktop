import type { TerminalPalette, ThemeAppearance } from "./appearance-types.js";

import { ACCENT_ROLE_DEFAULTS, type ResolvedColorScheme } from "./theme-tokens.js";

export { ACCENT_ROLE_DEFAULTS, APP_THEME_STORAGE_KEY } from "./theme-tokens.js";
const ansiRoles = [
	"black",
	"red",
	"green",
	"yellow",
	"blue",
	"magenta",
	"cyan",
	"white",
	"brightBlack",
	"brightRed",
	"brightGreen",
	"brightYellow",
	"brightBlue",
	"brightMagenta",
	"brightCyan",
	"brightWhite",
] as const;

type ShikiTheme =
	| "github-light"
	| "github-dark"
	| "pierre-light"
	| "pierre-dark"
	| "catppuccin-latte"
	| "catppuccin-mocha"
	| "dracula"
	| "gruvbox-light-medium"
	| "gruvbox-dark-medium"
	| "everforest-light"
	| "everforest-dark"
	| "nord";

/**
 * 30% foreground over the terminal background, xterm.js's default selection
 * strength. UI hover tints sit around 5% and disappear on the terminal canvas.
 */
function terminalSelectionBackground(foreground: string, background: string): string {
	return mixHex(foreground, background, 0.3);
}

type StringTuple<Tuple extends readonly unknown[]> = { [Index in keyof Tuple]: string };

type AnsiPalette = StringTuple<typeof ansiRoles>;

function terminalPalette(background: string, foreground: string, ansi: AnsiPalette) {
	return {
		...(Object.fromEntries(ansiRoles.map((role, index) => [role, ansi[index]])) as Record<
			(typeof ansiRoles)[number],
			string
		>),
		background,
		foreground,
		cursor: foreground,
		cursorAccent: background,
		selectionBackground: terminalSelectionBackground(foreground, background),
		selectionForeground: foreground,
	} satisfies TerminalPalette;
}

type RolePalette = {
	background: string;
	foreground: string;
	surface: string;
	draftComposer?: string;
	popover?: string;
	/**
	 * Shell glass behind the sidebar, title bar and pane gutters. Defaults to
	 * `background`, one step below the panes; a palette's deeper sidebar shade
	 * would put the chrome two steps down and read as too dark.
	 */
	sidebar?: string;
	hover: string;
	/**
	 * Hue of the shared state overlays (hover, selected). Defaults to the
	 * foreground; set it when the theme's identity hue lives in its surfaces
	 * rather than its text, or foreground washes read grey on them.
	 */
	stateTint?: string;
	/** Standing `--muted` fill. Defaults to `hover` when omitted. */
	mutedFill?: string;
	muted: string;
	border: string;
	primary: string;
	primaryForeground: string;
	ring?: string;
	/** Per-theme remap of accent roles onto existing tokens (see ACCENT_ROLE_DEFAULTS). */
	roles?: Partial<typeof ACCENT_ROLE_DEFAULTS>;
	ansi: AnsiPalette;
};

const KILO_YELLOW = "#ffdd00";

const LIGHT_STATUS = {
	error: "#9f1239",
	info: "#1e40af",
	success: "#166534",
	warning: "#92400e",
	update: "#166534",
};

/** Pale tints that stay readable on the role's own 10–20% tinted chips. */
const DARK_STATUS_TEXT = {
	error: "#ffe4e6",
	info: "#dbeafe",
	success: "#bbf7d0",
	warning: "#fde68a",
	update: "#bbf7d0",
};

/**
 * Saturated dark hues for dots, icons and plain status text, most vivid first
 * (Tailwind 400, then 300). The pale text tint is the last resort.
 */
const DARK_STATUS_CANDIDATES = {
	error: ["#f87171", "#fca5a5", DARK_STATUS_TEXT.error],
	info: ["#60a5fa", "#93c5fd", DARK_STATUS_TEXT.info],
	success: ["#4ade80", "#86efac", DARK_STATUS_TEXT.success],
	warning: ["#fbbf24", "#fcd34d", DARK_STATUS_TEXT.warning],
} as const;

const MIN_TEXT_CONTRAST = 4.5;

function relativeLuminance(hex: string): number {
	const [r, g, b] = [1, 3, 5].map((start) => {
		const value = Number.parseInt(hex.slice(start, start + 2), 16) / 255;
		return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
	}) as [number, number, number];
	return r * 0.2126 + g * 0.7152 + b * 0.0722;
}

function mixHex(top: string, bottom: string, amount: number): string {
	const channel = (hex: string, start: number) => Number.parseInt(hex.slice(start, start + 2), 16);
	return `#${[1, 3, 5]
		.map((start) =>
			Math.round(channel(top, start) * amount + channel(bottom, start) * (1 - amount))
				.toString(16)
				.padStart(2, "0"),
		)
		.join("")}`;
}

function contrastRatio(a: string, b: string): number {
	const [light, dark] = [relativeLuminance(a), relativeLuminance(b)].sort((x, y) => y - x) as [
		number,
		number,
	];
	return (light + 0.05) / (dark + 0.05);
}

function mostVividReadable(candidates: readonly string[], surfaces: readonly string[]): string {
	return (
		candidates.find((color) =>
			surfaces.every((surface) => contrastRatio(color, surface) >= MIN_TEXT_CONTRAST),
		) ?? candidates[candidates.length - 1]!
	);
}

function statusColors(p: RolePalette, mode: ResolvedColorScheme) {
	if (mode === "light") return { base: LIGHT_STATUS, text: LIGHT_STATUS };
	const surfaces = [p.background, p.surface, p.popover ?? p.surface];
	const pick = (role: keyof typeof DARK_STATUS_CANDIDATES) =>
		mostVividReadable(DARK_STATUS_CANDIDATES[role], surfaces);
	return {
		base: {
			error: pick("error"),
			info: pick("info"),
			success: pick("success"),
			warning: pick("warning"),
			update: DARK_STATUS_TEXT.update,
		},
		text: DARK_STATUS_TEXT,
	};
}

function variant(p: RolePalette, shiki: ShikiTheme, mode: ResolvedColorScheme) {
	// ANSI hues stay canonical. Status roles split in two: the base colour is
	// vivid for dots and icons, `-foreground` stays readable on tinted chips.
	const { base: status, text: statusText } = statusColors(p, mode);
	const terminal = terminalPalette(p.background, p.foreground, p.ansi);
	return {
		tokens: {
			background: p.background,
			foreground: p.foreground,
			card: p.surface,
			"composer-draft": p.draftComposer ?? p.surface,
			// Pane frames mix this into `--pane-raised`, which backs the glass
			// composer; it must stay solid even when `hover` is an overlay.
			"pane-raised-tint": p.mutedFill ?? p.hover,
			"card-foreground": p.foreground,
			popover: p.popover ?? p.surface,
			"popover-foreground": p.foreground,
			primary: p.primary,
			"primary-foreground": p.primaryForeground,
			secondary: p.hover,
			"secondary-foreground": p.foreground,
			muted: p.mutedFill ?? p.hover,
			"muted-foreground": p.muted,
			accent: p.hover,
			"accent-foreground": p.foreground,
			destructive: status.error,
			"destructive-foreground": statusText.error,
			border: p.border,
			input: p.border,
			ring: p.ring ?? p.primary,
			"chart-1": terminal.blue,
			"chart-2": terminal.green,
			"chart-3": terminal.yellow,
			"chart-4": terminal.magenta,
			"chart-5": terminal.cyan,
			sidebar: p.sidebar ?? p.background,
			"sidebar-foreground": p.foreground,
			"sidebar-primary": p.primary,
			"sidebar-primary-foreground": p.primaryForeground,
			// No `sidebar-accent`: sidebar hover/selected come from the shared
			// state scale in globals.css, so they match pane tabs in every theme.
			"sidebar-accent-foreground": p.foreground,
			...(p.stateTint ? { "state-tint": p.stateTint } : {}),
			"sidebar-border": p.border,
			"sidebar-ring": p.ring ?? p.primary,
			...ACCENT_ROLE_DEFAULTS,
			...p.roles,
			info: status.info,
			"info-foreground": statusText.info,
			success: status.success,
			"success-foreground": statusText.success,
			warning: status.warning,
			"warning-foreground": statusText.warning,
			// Thumb derives from muted text, not border: palette borders sit too
			// close to popover and pane surfaces for the thumb to be seen on them.
			"app-scrollbar-thumb": `color-mix(in srgb, ${p.muted} 40%, transparent)`,
			"app-scrollbar-thumb-hover": `color-mix(in srgb, ${p.muted} 60%, transparent)`,
			update: status.update,
			"update-surface": p.surface,
			"update-surface-hover": p.hover,
		},
		terminal,
		shiki,
	};
}

type ThemeTokens = ReturnType<typeof variant>["tokens"];

export type ThemeVariant = {
	tokens: ThemeTokens;
	/**
	 * Native window paint (Electron title bar, splash, window background), which
	 * accepts only sRGB colours. Defaults to the background and foreground tokens.
	 */
	chrome?: { background: string; foreground: string };
	terminal: TerminalPalette;
	shiki: ShikiTheme;
};

/*
 * Anaconda is the Anaconda Design System's token table, stated in full rather
 * than derived from a role palette so it renders exactly as the design system
 * does. Values stay in the system's oklch: converting the near-neutral Mist
 * steps to hex drops their hue, which tints every translucent mix built on
 * them (hover washes, hairlines, scrollbar). Native paint and the terminal take
 * hex equivalents. Its ANSI set has no bright hues; brights repeat the normals.
 */
const MIST = {
	50: "oklch(98.7% 0.002 197.1)",
	100: "oklch(96.3% 0.002 197.1)",
	200: "oklch(92.5% 0.005 214.3)",
	300: "oklch(87.2% 0.007 219.6)",
	400: "oklch(72.3% 0.014 214.4)",
	500: "oklch(56% 0.021 213.5)",
	800: "oklch(27.5% 0.011 216.9)",
	900: "oklch(21.8% 0.008 223.9)",
	950: "oklch(14.8% 0.004 228.8)",
} as const;
const ANACONDA_GREEN = "oklch(0.731 0.217 146.818)";
const ANACONDA_LIME = "oklch(0.888 0.188 138.763)";
const ANACONDA_DARK_BACKGROUND = `color-mix(in oklch, ${MIST[950]} 50%, ${MIST[900]})`;
const EMERALD_CHARTS = {
	"chart-1": "oklch(84.5% 0.143 164.978)",
	"chart-2": "oklch(69.6% 0.17 162.48)",
	"chart-3": "oklch(59.6% 0.145 163.225)",
	"chart-4": "oklch(50.8% 0.118 165.612)",
	"chart-5": "oklch(43.2% 0.095 166.913)",
};
const ANACONDA_SCROLLBAR = {
	"app-scrollbar-thumb": "color-mix(in oklch, var(--muted-foreground) 40%, transparent)",
	"app-scrollbar-thumb-hover": "color-mix(in oklch, var(--muted-foreground) 60%, transparent)",
};
const ANACONDA_UPDATE_SURFACES = {
	"update-surface": "color-mix(in oklch, var(--primary) 12%, transparent)",
	"update-surface-hover": "color-mix(in oklch, var(--primary) 18%, transparent)",
};

const ANACONDA_LIGHT: ThemeVariant = {
	tokens: {
		background: "#ffffff",
		foreground: MIST[950],
		card: "#ffffff",
		"composer-draft": "#ffffff",
		"pane-raised-tint": MIST[100],
		"card-foreground": MIST[950],
		popover: "#ffffff",
		"popover-foreground": MIST[950],
		primary: ANACONDA_GREEN,
		"primary-foreground": MIST[900],
		secondary: MIST[100],
		"secondary-foreground": MIST[900],
		muted: MIST[100],
		"muted-foreground": MIST[500],
		accent: MIST[100],
		"accent-foreground": MIST[900],
		destructive: "oklch(50.5% 0.213 27.518)",
		"destructive-foreground": "oklch(50.5% 0.213 27.518)",
		border: MIST[200],
		input: MIST[200],
		ring: MIST[400],
		...EMERALD_CHARTS,
		sidebar: MIST[100],
		"sidebar-foreground": MIST[950],
		"sidebar-primary": MIST[900],
		"sidebar-primary-foreground": MIST[50],
		"sidebar-accent-foreground": MIST[900],
		"sidebar-border": MIST[200],
		"sidebar-ring": MIST[400],
		"primary-ink": "var(--primary)",
		"primary-ink-foreground": "var(--primary-foreground)",
		"primary-soft": "var(--primary)",
		"primary-soft-foreground": "var(--primary-foreground)",
		"primary-brand": "var(--primary)",
		"primary-brand-foreground": "var(--primary-foreground)",
		"primary-brand-edge": "transparent",
		"primary-brand-badge": "var(--primary-soft)",
		"primary-brand-badge-foreground": "var(--primary-soft-foreground)",
		info: "oklch(54.6% 0.245 262.881)",
		"info-foreground": "oklch(54.6% 0.245 262.881)",
		success: ANACONDA_GREEN,
		"success-foreground": ANACONDA_GREEN,
		warning: "oklch(55.5% 0.163 48.998)",
		"warning-foreground": "oklch(55.5% 0.163 48.998)",
		...ANACONDA_SCROLLBAR,
		update: "oklch(0.567 0.165 147.295)",
		...ANACONDA_UPDATE_SURFACES,
	},
	chrome: { background: "#ffffff", foreground: "#090b0c" },
	terminal: terminalPalette("#ffffff", "#090b0c", [
		"#090b0c",
		"#e7000b",
		"#07ca4a",
		"#fe9a00",
		"#155dfc",
		"#9810fa",
		"#0092b8",
		"#f9fbfb",
		"#090b0c",
		"#e7000b",
		"#07ca4a",
		"#fe9a00",
		"#155dfc",
		"#9810fa",
		"#0092b8",
		"#f9fbfb",
	]),
	shiki: "pierre-light",
};

/**
 * Background sits halfway between Mist 950 and 900, with Mist 300 text:
 * brighter text halates on these near-black surfaces. Translucent hairlines
 * keep one weight over both the opaque panes and the vibrancy-backed sidebar.
 */
const ANACONDA_DARK: ThemeVariant = {
	tokens: {
		background: ANACONDA_DARK_BACKGROUND,
		foreground: MIST[300],
		card: MIST[900],
		"composer-draft": MIST[900],
		"pane-raised-tint": MIST[800],
		"card-foreground": MIST[300],
		popover: MIST[900],
		"popover-foreground": MIST[300],
		primary: ANACONDA_LIME,
		"primary-foreground": MIST[900],
		secondary: MIST[800],
		"secondary-foreground": MIST[300],
		muted: MIST[800],
		"muted-foreground": MIST[400],
		accent: MIST[800],
		"accent-foreground": MIST[300],
		destructive: "oklch(70.4% 0.191 22.216)",
		"destructive-foreground": "oklch(70.4% 0.191 22.216)",
		border: `color-mix(in oklch, ${MIST[300]} 12%, transparent)`,
		input: "color-mix(in oklch, #fff 15%, transparent)",
		ring: MIST[500],
		...EMERALD_CHARTS,
		sidebar: ANACONDA_DARK_BACKGROUND,
		"sidebar-foreground": MIST[300],
		"sidebar-primary": "oklch(48.8% 0.243 264.376)",
		"sidebar-primary-foreground": MIST[50],
		"sidebar-accent-foreground": MIST[300],
		"sidebar-border": `color-mix(in oklch, ${MIST[300]} 6%, transparent)`,
		"sidebar-ring": MIST[500],
		...ACCENT_ROLE_DEFAULTS,
		info: "oklch(70.7% 0.165 254.624)",
		"info-foreground": "oklch(70.7% 0.165 254.624)",
		success: "oklch(0.856 0.12 154.325)",
		"success-foreground": "oklch(0.856 0.12 154.325)",
		warning: "oklch(82.8% 0.189 84.429)",
		"warning-foreground": "oklch(82.8% 0.189 84.429)",
		...ANACONDA_SCROLLBAR,
		update: "var(--primary)",
		...ANACONDA_UPDATE_SURFACES,
	},
	chrome: { background: "#101314", foreground: "#d0d6d8" },
	terminal: terminalPalette("#101314", "#f9fbfb", [
		"#22292b",
		"#ff6467",
		"#96f778",
		"#a5f28d",
		"#50a2ff",
		"#c27aff",
		"#00d3f3",
		"#f9fbfb",
		"#22292b",
		"#ff6467",
		"#96f778",
		"#a5f28d",
		"#50a2ff",
		"#c27aff",
		"#00d3f3",
		"#f9fbfb",
	]),
	shiki: "pierre-dark",
};

export interface AppTheme {
	id: string;
	name: string;
	variants: Record<ResolvedColorScheme, ThemeVariant>;
}

export const APP_THEMES = [
	{
		id: "kilo",
		name: "Kilo",
		variants: {
			light: variant(
				{
					background: "#ffffff",
					foreground: "#0a0a0a",
					surface: "#ffffff",
					sidebar: "#f4f4f4",
					// Overlay so it reads on the grey chrome and white panes alike.
					hover: "color-mix(in oklch, var(--foreground) 5%, transparent)",
					mutedFill: "#f5f5f5",
					muted: "#737373",
					border: "#e5e5e5",
					// Mono: actions use ink; Kilo yellow is reserved for the logo and brand roles.
					primary: "#0a0a0a",
					primaryForeground: "#ffffff",
					ring: "#737373",
					// Yellow is ~1.35:1 on white, so the brand fill gets a hairline edge.
					roles: {
						"primary-brand": KILO_YELLOW,
						"primary-brand-foreground": "#1f1f1f",
						"primary-brand-edge": "rgb(0 0 0 / 0.12)",
						"primary-brand-badge": KILO_YELLOW,
						"primary-brand-badge-foreground": "#1f1f1f",
					},
					ansi: [
						"#1f1f1f",
						"#dc2626",
						"#16a34a",
						"#d28100",
						"#2563eb",
						"#9333ea",
						"#009689",
						"#d4d4d8",
						"#71717a",
						"#ef4444",
						"#22c55e",
						"#f0a900",
						"#3b82f6",
						"#a855f7",
						"#00baa9",
						"#fafafa",
					],
				},
				"github-light",
				"light",
			),
			// Based on Kilo design v0.2.0, with neutral surfaces tuned for desktop.
			// neutral-300: near-white halates on these near-black surfaces.
			dark: variant(
				{
					background: "#111111",
					foreground: "#d4d4d4",
					surface: "#181818",
					draftComposer: "#1f1f1f",
					popover: "#2b2b2b",
					sidebar: "#0e0e0e",
					// Overlay, not a solid step: #333333 lifts the sidebar too hard,
					// and any solid dark enough for the sidebar reads as a hole on the
					// #2b2b2b popover. 5% matches main's stock foreground/5 hover.
					hover: "color-mix(in oklch, var(--foreground) 5%, transparent)",
					mutedFill: "#333333",
					muted: "#a3a3a3",
					// Translucent so dividers read on every surface: #292929 over the
					// background as before, #404040 over the #2b2b2b popover (a solid
					// #292929 vanished there).
					border: "rgb(255 255 255 / 0.1)",
					// Mono: actions use ink; Kilo yellow is reserved for the logo and brand roles.
					primary: "#ededed",
					primaryForeground: "#111111",
					ring: "#a3a3a3",
					roles: {
						"primary-brand": KILO_YELLOW,
						"primary-brand-foreground": "#1f1f1f",
						// Inverse in dark: a second solid yellow beside Send reads loud.
						"primary-brand-badge": "#262626",
						"primary-brand-badge-foreground": KILO_YELLOW,
					},
					ansi: [
						"#111111",
						"#f87171",
						"#4ade80",
						"#f7f586",
						"#60a5fa",
						"#c084fc",
						"#00d4c2",
						"#a3a3a3",
						"#7a7a7a",
						"#fca5a5",
						"#86efac",
						"#fdd94a",
						"#93c5fd",
						"#d8b4fe",
						"#4ce7d7",
						"#fafafa",
					],
				},
				"github-dark",
				"dark",
			),
		},
	},
	{
		id: "anaconda",
		name: "Anaconda",
		variants: { light: ANACONDA_LIGHT, dark: ANACONDA_DARK },
	},
	{
		id: "dracula",
		name: "Dracula",
		variants: {
			// Curated light companion, not an official Dracula light theme. Latte supplies light syntax.
			light: variant(
				{
					background: "#f8f7fc",
					foreground: "#282a36",
					surface: "#ffffff",
					sidebar: "#efedf6",
					hover: "#e5e1f0",
					muted: "#625b78",
					border: "#d4cde4",
					primary: "#7040b0",
					primaryForeground: "#ffffff",
					ansi: [
						"#282a36",
						"#b42336",
						"#28753c",
						"#886000",
						"#3459a5",
						"#8840a0",
						"#087b83",
						"#d4cde4",
						"#625b78",
						"#bc344b",
						"#347c46",
						"#946600",
						"#4566b0",
						"#9950ae",
						"#16818a",
						"#f8f7fc",
					],
				},
				"catppuccin-latte",
				"light",
			),
			dark: variant(
				{
					background: "#282a36",
					foreground: "#f8f8f2",
					surface: "#303341",
					hover: "#44475a",
					// Dracula purple: its neutral foreground would wash the violet
					// surfaces toward grey.
					stateTint: "#bd93f9",
					muted: "#a6a9c6",
					border: "#555970",
					primary: "#bd93f9",
					primaryForeground: "#282a36",
					ansi: [
						"#21222c",
						"#ff5555",
						"#50fa7b",
						"#f1fa8c",
						"#bd93f9",
						"#ff79c6",
						"#8be9fd",
						"#f8f8f2",
						"#6272a4",
						"#ff6e6e",
						"#69ff94",
						"#ffffa5",
						"#d6acff",
						"#ff92df",
						"#a4ffff",
						"#ffffff",
					],
				},
				"dracula",
				"dark",
			),
		},
	},
	{
		id: "catppuccin",
		name: "Catppuccin",
		variants: {
			light: variant(
				{
					background: "#eff1f5",
					foreground: "#4c4f69",
					surface: "#ffffff",
					sidebar: "#e6e9ef",
					hover: "#ccd0da",
					muted: "#5c5f77",
					border: "#bcc0cc",
					primary: "#8839ef",
					primaryForeground: "#ffffff",
					ansi: [
						"#5c5f77",
						"#d20f39",
						"#40a02b",
						"#df8e1d",
						"#1e66f5",
						"#ea76cb",
						"#179299",
						"#acb0be",
						"#6c6f85",
						"#d20f39",
						"#40a02b",
						"#df8e1d",
						"#1e66f5",
						"#ea76cb",
						"#179299",
						"#bcc0cc",
					],
				},
				"catppuccin-latte",
				"light",
			),
			dark: variant(
				{
					background: "#1e1e2e",
					foreground: "#cdd6f4",
					surface: "#313244",
					hover: "#45475a",
					muted: "#a6adc8",
					border: "#585b70",
					primary: "#cba6f7",
					primaryForeground: "#1e1e2e",
					ansi: [
						"#45475a",
						"#f38ba8",
						"#a6e3a1",
						"#f9e2af",
						"#89b4fa",
						"#f5c2e7",
						"#94e2d5",
						"#bac2de",
						"#585b70",
						"#f38ba8",
						"#a6e3a1",
						"#f9e2af",
						"#89b4fa",
						"#f5c2e7",
						"#94e2d5",
						"#a6adc8",
					],
				},
				"catppuccin-mocha",
				"dark",
			),
		},
	},
	{
		id: "gruvbox",
		name: "Gruvbox",
		variants: {
			light: variant(
				{
					background: "#fbf1c7",
					foreground: "#3c3836",
					surface: "#f9f5d7",
					sidebar: "#f2e5bc",
					hover: "#ebdbb2",
					muted: "#665c54",
					border: "#d5c4a1",
					primary: "#9d0006",
					primaryForeground: "#fbf1c7",
					ansi: [
						"#fbf1c7",
						"#cc241d",
						"#98971a",
						"#d79921",
						"#458588",
						"#b16286",
						"#689d6a",
						"#7c6f64",
						"#928374",
						"#9d0006",
						"#79740e",
						"#b57614",
						"#076678",
						"#8f3f71",
						"#427b58",
						"#3c3836",
					],
				},
				"gruvbox-light-medium",
				"light",
			),
			dark: variant(
				{
					background: "#282828",
					foreground: "#ebdbb2",
					surface: "#32302f",
					hover: "#3c3836",
					muted: "#bdae93",
					border: "#504945",
					primary: "#fabd2f",
					primaryForeground: "#282828",
					ansi: [
						"#282828",
						"#cc241d",
						"#98971a",
						"#d79921",
						"#458588",
						"#b16286",
						"#689d6a",
						"#a89984",
						"#928374",
						"#fb4934",
						"#b8bb26",
						"#fabd2f",
						"#83a598",
						"#d3869b",
						"#8ec07c",
						"#ebdbb2",
					],
				},
				"gruvbox-dark-medium",
				"dark",
			),
		},
	},
	{
		id: "github",
		name: "GitHub",
		variants: {
			light: variant(
				{
					background: "#ffffff",
					foreground: "#24292f",
					surface: "#ffffff",
					sidebar: "#f6f8fa",
					hover: "#eaeef2",
					muted: "#57606a",
					border: "#d0d7de",
					primary: "#0969da",
					primaryForeground: "#ffffff",
					ansi: [
						"#24292f",
						"#cf222e",
						"#116329",
						"#4d2d00",
						"#0969da",
						"#8250df",
						"#1b7c83",
						"#6e7781",
						"#57606a",
						"#a40e26",
						"#1a7f37",
						"#633c01",
						"#218bff",
						"#a475f9",
						"#3192aa",
						"#8c959f",
					],
				},
				"github-light",
				"light",
			),
			dark: variant(
				{
					background: "#0d1117",
					foreground: "#e6edf3",
					surface: "#161b22",
					hover: "#21262d",
					muted: "#8b949e",
					border: "#30363d",
					primary: "#58a6ff",
					primaryForeground: "#0d1117",
					ansi: [
						"#484f58",
						"#ff7b72",
						"#3fb950",
						"#d29922",
						"#58a6ff",
						"#bc8cff",
						"#39c5cf",
						"#b1bac4",
						"#6e7681",
						"#ffa198",
						"#56d364",
						"#e3b341",
						"#79c0ff",
						"#d2a8ff",
						"#56d4dd",
						"#f0f6fc",
					],
				},
				"github-dark",
				"dark",
			),
		},
	},
	{
		id: "everforest",
		name: "Everforest",
		variants: {
			light: variant(
				{
					background: "#fdf6e3",
					foreground: "#5c6a72",
					surface: "#fffbef",
					sidebar: "#f4f0d9",
					hover: "#efebd4",
					muted: "#626f62",
					border: "#d3d7bf",
					primary: "#526d32",
					primaryForeground: "#ffffff",
					ansi: [
						"#5c6a72",
						"#f85552",
						"#8da101",
						"#dfa000",
						"#3a94c5",
						"#df69ba",
						"#35a77c",
						"#dfddc8",
						"#829181",
						"#e66868",
						"#93b259",
						"#d1b171",
						"#7fbbb3",
						"#d699b6",
						"#83c092",
						"#fdf6e3",
					],
				},
				"everforest-light",
				"light",
			),
			dark: variant(
				{
					background: "#2d353b",
					foreground: "#d3c6aa",
					surface: "#343f44",
					hover: "#3d484d",
					muted: "#a7b4aa",
					border: "#4f585e",
					primary: "#a7c080",
					primaryForeground: "#232a2e",
					ansi: [
						"#343f44",
						"#e67e80",
						"#a7c080",
						"#dbbc7f",
						"#7fbbb3",
						"#d699b6",
						"#83c092",
						"#d3c6aa",
						"#859289",
						"#e67e80",
						"#a7c080",
						"#dbbc7f",
						"#7fbbb3",
						"#d699b6",
						"#83c092",
						"#e4e1cd",
					],
				},
				"everforest-dark",
				"dark",
			),
		},
	},
	{
		id: "nord",
		name: "Nord",
		variants: {
			// Curated Snow Storm companion; Nord has no official light Shiki builtin.
			light: variant(
				{
					background: "#eceff4",
					foreground: "#2e3440",
					surface: "#f8fafc",
					sidebar: "#e5e9f0",
					hover: "#d8dee9",
					muted: "#4c566a",
					border: "#b8c2d2",
					primary: "#466a91",
					primaryForeground: "#ffffff",
					ansi: [
						"#2e3440",
						"#a43b4b",
						"#4f6f36",
						"#866320",
						"#466a91",
						"#86547e",
						"#347580",
						"#d8dee9",
						"#4c566a",
						"#ad4454",
						"#597a40",
						"#916e2c",
						"#50759c",
						"#905e88",
						"#3e7f8a",
						"#eceff4",
					],
				},
				"github-light",
				"light",
			),
			dark: variant(
				{
					background: "#2e3440",
					foreground: "#eceff4",
					surface: "#3b4252",
					hover: "#434c5e",
					muted: "#a5b1c5",
					border: "#4c566a",
					primary: "#88c0d0",
					primaryForeground: "#2e3440",
					ansi: [
						"#3b4252",
						"#bf616a",
						"#a3be8c",
						"#ebcb8b",
						"#81a1c1",
						"#b48ead",
						"#88c0d0",
						"#e5e9f0",
						"#4c566a",
						"#bf616a",
						"#a3be8c",
						"#ebcb8b",
						"#81a1c1",
						"#b48ead",
						"#8fbcbb",
						"#eceff4",
					],
				},
				"nord",
				"dark",
			),
		},
	},
] as const satisfies readonly AppTheme[];

export const ACCENTS = [
	{
		id: "theme",
		name: "Theme",
		light: { color: "#07ca4a", foreground: "#161b1d" },
		dark: { color: "#96f778", foreground: "#161b1d" },
	},
	{
		id: "blue",
		name: "Blue",
		light: { color: "#1d4ed8", foreground: "#ffffff" },
		dark: { color: "#93c5fd", foreground: "#172554" },
	},
	{
		id: "purple",
		name: "Purple",
		light: { color: "#7e22ce", foreground: "#ffffff" },
		dark: { color: "#d8b4fe", foreground: "#3b0764" },
	},
	{
		id: "pink",
		name: "Pink",
		light: { color: "#be185d", foreground: "#ffffff" },
		dark: { color: "#f9a8d4", foreground: "#500724" },
	},
	{
		id: "red",
		name: "Red",
		light: { color: "#b91c1c", foreground: "#ffffff" },
		dark: { color: "#fca5a5", foreground: "#450a0a" },
	},
	{
		id: "orange",
		name: "Orange",
		light: { color: "#9a3412", foreground: "#ffffff" },
		dark: { color: "#fdba74", foreground: "#431407" },
	},
	{
		id: "green",
		name: "Green",
		light: { color: "#166534", foreground: "#ffffff" },
		dark: { color: "#86efac", foreground: "#052e16" },
	},
] as const;

export interface AppThemePreferences {
	themeId: string;
	accentId: string;
}

export const DEFAULT_APP_THEME_PREFERENCES: AppThemePreferences = {
	themeId: "kilo",
	accentId: "theme",
};

const CUSTOM_ACCENT_HEX = /^#[0-9a-f]{6}$/i;
const LIGHT_CONTRAST_SURFACE = APP_THEMES.map(
	({ id }) => getThemeChrome(id).light.background,
).reduce((darkest, bg) => (relativeLuminance(bg) < relativeLuminance(darkest) ? bg : darkest));
const DARK_CONTRAST_SURFACE = APP_THEMES.map(({ id }) => getThemeChrome(id).dark.background).reduce(
	(lightest, bg) => (relativeLuminance(bg) > relativeLuminance(lightest) ? bg : lightest),
);

export type AccentPalette = Record<ResolvedColorScheme, { color: string; foreground: string }>;

export function isCustomAccent(accentId: string): boolean {
	return CUSTOM_ACCENT_HEX.test(accentId);
}

function normalizeCustomAccent(value: unknown): string | null {
	if (typeof value !== "string") return null;
	const trimmed = value.trim();
	return CUSTOM_ACCENT_HEX.test(trimmed) ? trimmed.toLowerCase() : null;
}

function hexToHsl(hex: string): [number, number, number] {
	const r = Number.parseInt(hex.slice(1, 3), 16) / 255;
	const g = Number.parseInt(hex.slice(3, 5), 16) / 255;
	const b = Number.parseInt(hex.slice(5, 7), 16) / 255;
	const max = Math.max(r, g, b);
	const min = Math.min(r, g, b);
	const l = (max + min) / 2;
	if (max === min) return [0, 0, l];
	const d = max - min;
	const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
	let h = 0;
	if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
	else if (max === g) h = (b - r) / d + 2;
	else h = (r - g) / d + 4;
	return [h / 6, s, l];
}

function hslToHex(h: number, s: number, l: number): string {
	const channel = (offset: number) => {
		const k = (offset + h * 12) % 12;
		const a = s * Math.min(l, 1 - l);
		const value = l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
		return Math.round(value * 255)
			.toString(16)
			.padStart(2, "0");
	};
	return `#${channel(0)}${channel(8)}${channel(4)}`;
}

function adjustLightnessForContrast(
	hex: string,
	surface: string,
	direction: "darken" | "lighten",
): string {
	if (contrastRatio(hex, surface) >= MIN_TEXT_CONTRAST) return hex;
	const [h, s, l] = hexToHsl(hex);
	let low = direction === "darken" ? 0 : l;
	let high = direction === "darken" ? l : 1;
	let best = direction === "darken" ? "#000000" : "#ffffff";
	for (let step = 0; step < 14; step += 1) {
		const mid = (low + high) / 2;
		const candidate = hslToHex(h, s, mid);
		if (contrastRatio(candidate, surface) >= MIN_TEXT_CONTRAST) {
			best = candidate;
			if (direction === "darken") low = mid;
			else high = mid;
		} else if (direction === "darken") {
			high = mid;
		} else {
			low = mid;
		}
	}
	return best;
}

function customAccentPalette(hex: string): AccentPalette {
	const [h, s] = hexToHsl(hex);
	const lightColor = adjustLightnessForContrast(hex, LIGHT_CONTRAST_SURFACE, "darken");
	const darkColor = adjustLightnessForContrast(hex, DARK_CONTRAST_SURFACE, "lighten");
	const tintedDarkInk = hslToHex(h, Math.min(s, 0.7), 0.1);
	const darkForeground =
		contrastRatio(darkColor, tintedDarkInk) >= MIN_TEXT_CONTRAST ? tintedDarkInk : "#090b0c";
	return {
		light: { color: lightColor, foreground: "#ffffff" },
		dark: { color: darkColor, foreground: darkForeground },
	};
}

export function normalizeAppThemePreferences(value: unknown): AppThemePreferences {
	const input =
		value !== null && typeof value === "object" && !Array.isArray(value)
			? (value as Record<string, unknown>)
			: {};
	return {
		themeId:
			APP_THEMES.find(({ id }) => id === input.themeId)?.id ??
			DEFAULT_APP_THEME_PREFERENCES.themeId,
		accentId:
			ACCENTS.find(({ id }) => id === input.accentId)?.id ??
			normalizeCustomAccent(input.accentId) ??
			"theme",
	};
}

export function getThemeVariant(themeId: string, mode: ResolvedColorScheme): ThemeVariant {
	const theme =
		APP_THEMES.find(({ id }) => id === themeId) ??
		APP_THEMES.find(({ id }) => id === DEFAULT_APP_THEME_PREFERENCES.themeId)!;
	return theme.variants[mode];
}

export function resolveAccentPalette(accentId: string): AccentPalette | null {
	const preset = ACCENTS.find(({ id }) => id === accentId && id !== "theme");
	if (preset) return { light: preset.light, dark: preset.dark };
	const custom = normalizeCustomAccent(accentId);
	return custom ? customAccentPalette(custom) : null;
}

export function resolveAccentColor(accentId: string, mode: ResolvedColorScheme): string | null {
	return resolveAccentPalette(accentId)?.[mode].color ?? null;
}

function accentTokens(accent: AccentPalette, mode: ResolvedColorScheme): Record<string, string> {
	const { color, foreground } = accent[mode];
	return {
		...ACCENT_ROLE_DEFAULTS,
		primary: color,
		"primary-foreground": foreground,
		ring: color,
		"sidebar-primary": color,
		"sidebar-primary-foreground": foreground,
		"sidebar-ring": color,
	};
}

const SCHEME_SELECTORS: Record<ResolvedColorScheme, string> = {
	light: "html:root",
	dark: 'html:root[data-theme="dark"]',
};

function schemeRules(tokensFor: (mode: ResolvedColorScheme) => Record<string, string>): string {
	return (["light", "dark"] as const)
		.map((mode) => {
			const declarations = Object.entries(tokensFor(mode))
				.map(([key, value]) => `--${key}:${value};`)
				.join("");
			return `${SCHEME_SELECTORS[mode]}{${declarations}}`;
		})
		.join("");
}

export function themeCss(preferences: AppThemePreferences): string {
	const { themeId, accentId } = normalizeAppThemePreferences(preferences);
	const accent = resolveAccentPalette(accentId);
	return schemeRules((mode) => ({
		...getThemeVariant(themeId, mode).tokens,
		...(accent && accentTokens(accent, mode)),
	}));
}

/**
 * The accent's overrides alone. The pre-paint bootstrap appends this after the
 * saved theme's CSS, so it must not restate any theme surface.
 */
export function accentCss(accentId: string): string {
	const accent = resolveAccentPalette(accentId);
	return accent ? schemeRules((mode) => accentTokens(accent, mode)) : "";
}

export function getThemeAppearance(
	preferences: AppThemePreferences,
	mode: ResolvedColorScheme,
): ThemeAppearance {
	const { themeId } = normalizeAppThemePreferences(preferences);
	const { terminal, shiki } = getThemeVariant(themeId, mode);
	return { mode, themeId, terminal, shiki };
}

export function getThemeChrome(themeId: string): {
	light: { background: string; foreground: string };
	dark: { background: string; foreground: string };
} {
	const chrome = ({ chrome, tokens }: ThemeVariant) =>
		chrome ?? { background: tokens.background, foreground: tokens.foreground };
	return {
		light: chrome(getThemeVariant(themeId, "light")),
		dark: chrome(getThemeVariant(themeId, "dark")),
	};
}
