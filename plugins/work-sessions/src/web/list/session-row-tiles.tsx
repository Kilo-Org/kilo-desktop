import {
	BotIcon,
	CircleAlertIcon,
	FolderIcon,
	FolderXIcon,
	ShieldAlertIcon,
	TerminalIcon,
} from "lucide-react";
import type { FC } from "react";

import { cn } from "@kilo-desktop/ui/lib/utils";

/** Tinted 16×16 workspace folder pill used in eyebrows, workspace shelves, and archived rows. */
export const WorkspaceFolderPill: FC<{
	color: string | undefined;
	/** A session outside any workspace: grey, with the workspace picker's "No workspace" icon. */
	unscoped?: boolean | undefined;
	dimmed?: boolean | undefined;
	className?: string | undefined;
}> = ({ color, unscoped = false, dimmed = false, className }) => {
	const tint = unscoped ? undefined : color;
	const Icon = unscoped ? FolderXIcon : FolderIcon;
	return (
		<span
			aria-hidden
			className={cn(
				"flex size-4 shrink-0 items-center justify-center rounded-[4px]",
				!tint && "bg-muted/70 text-muted-foreground",
				dimmed && "opacity-75",
				className,
			)}
			style={
				tint
					? {
							backgroundColor: `color-mix(in srgb, ${tint} ${dimmed ? "12%" : "15%"}, transparent)`,
							color: tint,
						}
					: undefined
			}
		>
			<Icon className="size-2.5" strokeWidth={2.2} />
		</span>
	);
};

export type ActivityTileKind =
	| "permission"
	| "question"
	| "working"
	| "terminal-running"
	| "unread"
	| "idle"
	| "error";

const MAX_STACKED_TILES = 3;

const TILE_Z_INDEX = ["z-4", "z-3", "z-2"] as const;
const TILE_OFFSET = ["", "-ml-0.75", "-ml-0.75"] as const;

/**
 * 18×18 rounded-square status tile for an agent or running terminal pane.
 * Shape distinguishes pane-level items (rounded squares) from in-chat subagents (circles).
 */
export const ActivityTile: FC<{
	kind: ActivityTileKind;
	activeSurface?: boolean | undefined;
	stacked?: boolean | undefined;
	className?: string | undefined;
}> = ({ kind, activeSurface = false, stacked = false, className }) => {
	const cutout = stacked ? "[box-shadow:0_0_0_1px_var(--sidebar)]" : undefined;

	switch (kind) {
		case "permission":
			return (
				<span
					aria-hidden
					data-tile-kind="permission"
					className={cn(
						"border-warning bg-warning-surface text-warning flex size-4.5 shrink-0 items-center justify-center rounded-[5px] border-[1.25px]",
						cutout,
						className,
					)}
				>
					<ShieldAlertIcon className="size-[11px]" strokeWidth={2.3} />
				</span>
			);
		case "question":
			return (
				<span
					aria-hidden
					data-tile-kind="question"
					className={cn(
						"border-info bg-info-surface text-info flex size-4.5 shrink-0 items-center justify-center rounded-[5px] border-[1.25px]",
						cutout,
						className,
					)}
				>
					<svg width="11" height="11" viewBox="0 0 24 24" fill="none">
						<path
							d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"
							stroke="currentColor"
							strokeWidth="2.5"
							strokeLinecap="round"
							strokeLinejoin="round"
						/>
						<path
							d="M12 17h.01"
							stroke="currentColor"
							strokeWidth="2.5"
							strokeLinecap="round"
							strokeLinejoin="round"
						/>
					</svg>
				</span>
			);
		case "working":
			return (
				<span
					aria-hidden
					data-tile-kind="working"
					className={cn(
						"text-foreground/85 relative flex size-4.5 shrink-0 items-center justify-center rounded-[5px]",
						activeSurface ? "bg-state-selected-strong" : "bg-muted/70",
						cutout,
						className,
					)}
				>
					<BotIcon className="size-[11px]" strokeWidth={2.2} />
					<svg
						width="18"
						height="18"
						viewBox="0 0 28 28"
						fill="none"
						className="pointer-events-none absolute inset-0"
					>
						<rect
							x="1"
							y="1"
							width="26"
							height="26"
							rx="8"
							className="stroke-success/30"
							strokeWidth="2"
						/>
						<rect
							x="1"
							y="1"
							width="26"
							height="26"
							rx="8"
							className="stroke-success motion-safe:animate-[session-tile-spin_1.4s_linear_infinite]"
							strokeWidth="2"
							strokeLinecap="round"
							strokeDasharray="22.6 67.7"
						/>
					</svg>
				</span>
			);
		case "terminal-running":
			return (
				<span
					aria-hidden
					data-tile-kind="terminal-running"
					className={cn(
						"border-success/45 bg-muted/60 text-success flex size-4.5 shrink-0 items-center justify-center rounded-[5px] border-[1.25px]",
						cutout,
						className,
					)}
				>
					<TerminalIcon className="size-[11px]" strokeWidth={2.2} />
				</span>
			);
		case "unread":
			return (
				<span
					aria-hidden
					data-tile-kind="unread"
					className={cn(
						"border-foreground/15 bg-muted/60 text-muted-foreground relative flex size-4.5 shrink-0 items-center justify-center rounded-[5px] border-[1.25px]",
						cutout,
						className,
					)}
				>
					<BotIcon className="size-[11px]" strokeWidth={2.2} />
					<span className="bg-primary-brand border-sidebar absolute -right-0.5 -bottom-0.5 size-2 rounded-full border-[1.5px]" />
				</span>
			);
		case "error":
			return (
				<span
					aria-hidden
					data-tile-kind="error"
					className={cn(
						"border-destructive bg-destructive/15 text-destructive flex size-4.5 shrink-0 items-center justify-center rounded-[5px] border-[1.25px]",
						cutout,
						className,
					)}
				>
					<CircleAlertIcon className="size-[11px]" strokeWidth={2.3} />
				</span>
			);
		case "idle":
			return (
				<span
					aria-hidden
					data-tile-kind="idle"
					className={cn(
						"border-foreground/15 bg-muted/40 text-muted-foreground/75 flex size-4.5 shrink-0 items-center justify-center rounded-[5px] border-[1.25px]",
						cutout,
						className,
					)}
				>
					<BotIcon className="size-[11px]" strokeWidth={2.2} />
				</span>
			);
	}
};

/**
 * Folded activity stack: renders 1 tile directly or up to 3 overlapping tiles
 * with a `+N` overflow tile when a session has 4+ agents.
 */
export const ActivityTileStack: FC<{
	tiles: readonly {
		readonly key: string;
		readonly kind: ActivityTileKind;
		/** A closed chat's tile: dimmed, so it doesn't read as live work. */
		readonly closed?: boolean | undefined;
	}[];
}> = ({ tiles }) => {
	if (tiles.length === 0) return null;
	if (tiles.length === 1) {
		const only = tiles[0]!;
		return (
			<span data-flip-key={only.key} className={cn("flex shrink-0", only.closed && "opacity-50")}>
				<ActivityTile kind={only.kind} />
			</span>
		);
	}
	const visible = tiles.slice(0, MAX_STACKED_TILES);
	const hidden = tiles.slice(MAX_STACKED_TILES);
	return (
		<span className="flex shrink-0 items-center" data-qa-id="session-list-activity-stack">
			{visible.map((tile, index) => (
				<span
					key={tile.key}
					data-flip-key={tile.key}
					// Tiles tint with translucent fills; a solid backing keeps the tile behind from showing through the overlap.
					className={cn(
						"bg-sidebar relative flex shrink-0 rounded-[5px]",
						TILE_Z_INDEX[index],
						TILE_OFFSET[index],
					)}
				>
					<ActivityTile
						kind={tile.kind}
						stacked
						className={tile.closed ? "opacity-50" : undefined}
					/>
				</span>
			))}
			{hidden.length > 0 ? (
				<span
					aria-hidden
					data-flip-key={STACK_OVERFLOW_FLIP_KEY}
					data-flip-from={hidden[0]!.key}
					className="border-foreground/15 bg-popover text-muted-foreground relative z-1 -ml-0.75 flex size-4.5 shrink-0 items-center justify-center rounded-[5px] border-[1.25px] text-[9px] leading-none font-semibold tabular-nums [box-shadow:0_0_0_1px_var(--sidebar)]"
				>
					+{hidden.length}
				</span>
			) : null}
		</span>
	);
};

/** Flip key of the stack's `+N` tile: agents hidden behind it unfold from there. */
export const STACK_OVERFLOW_FLIP_KEY = "stack-overflow";

/** Keys of the tiles a folded stack hides behind its `+N`. */
export function hiddenStackKeys(tiles: readonly { readonly key: string }[]): ReadonlySet<string> {
	return new Set(tiles.length > 1 ? tiles.slice(MAX_STACKED_TILES).map((tile) => tile.key) : []);
}

interface SwarmPalette {
	readonly surfaceClass: string;
	readonly ringClass: string;
}

const SWARM_PALETTES: readonly SwarmPalette[] = [
	{
		surfaceClass: "bg-violet-500/15 text-violet-700 dark:bg-violet-500/20 dark:text-violet-300",
		ringClass: "border-violet-500/45 dark:border-violet-400/50",
	},
	{
		surfaceClass: "bg-fuchsia-500/15 text-fuchsia-700 dark:bg-fuchsia-500/20 dark:text-fuchsia-300",
		ringClass: "border-fuchsia-500/45 dark:border-fuchsia-400/50",
	},
	{
		surfaceClass: "bg-sky-500/15 text-sky-700 dark:bg-sky-500/20 dark:text-sky-300",
		ringClass: "border-sky-500/45 dark:border-sky-400/50",
	},
	{
		surfaceClass: "bg-teal-500/15 text-teal-700 dark:bg-teal-500/20 dark:text-teal-300",
		ringClass: "border-teal-500/45 dark:border-teal-400/50",
	},
	{
		surfaceClass: "bg-amber-500/15 text-amber-700 dark:bg-amber-500/20 dark:text-amber-300",
		ringClass: "border-amber-500/45 dark:border-amber-400/50",
	},
];

function hashString(input: string): number {
	let hash = 2166136261;
	for (let i = 0; i < input.length; i++) {
		hash ^= input.charCodeAt(i);
		hash = Math.imul(hash, 16777619);
	}
	return hash >>> 0;
}

const SwarmMonsterSvg: FC<{ variant: number; stroke: string }> = ({ variant, stroke }) => {
	switch (variant % 3) {
		case 0:
			return (
				<svg width="10" height="10" viewBox="0 0 24 24" fill="none">
					<path
						d="M4 21v-9a8 8 0 0 1 16 0v9"
						stroke={stroke}
						strokeWidth="2.2"
						strokeLinecap="round"
						strokeLinejoin="round"
					/>
					<path
						d="M9 3.6 8 1.5M15 3.6l1-2.1"
						stroke={stroke}
						strokeWidth="2.2"
						strokeLinecap="round"
						strokeLinejoin="round"
					/>
					<circle cx="9.25" cy="12" r="1.75" stroke={stroke} strokeWidth="2.2" />
					<circle cx="14.75" cy="12" r="1.75" stroke={stroke} strokeWidth="2.2" />
					<path
						d="M11 12h2M10.5 16.5c1 .6 2 .6 3 0"
						stroke={stroke}
						strokeWidth="2.2"
						strokeLinecap="round"
						strokeLinejoin="round"
					/>
				</svg>
			);
		case 1:
			return (
				<svg width="10" height="10" viewBox="0 0 24 24" fill="none">
					<path
						d="M7.5 11a4.5 4.5 0 0 1 9 0v3.5a4.5 4.5 0 0 1-9 0z"
						stroke={stroke}
						strokeWidth="2.2"
						strokeLinecap="round"
						strokeLinejoin="round"
					/>
					<path
						d="M12 3.5C7.5 3.5 4.5 6.5 4.5 11c0 3-1.5 4-1.5 6.5S4.5 21 3.5 22M12 3.5c4.5 0 7.5 3 7.5 7.5 0 3 1.5 4 1.5 6.5S19.5 21 20.5 22"
						stroke={stroke}
						strokeWidth="2.2"
						strokeLinecap="round"
						strokeLinejoin="round"
					/>
					<path
						d="M9.5 4 8.5 1.5M14.5 4l1-2.5"
						stroke={stroke}
						strokeWidth="2.2"
						strokeLinecap="round"
						strokeLinejoin="round"
					/>
					<circle cx="10.5" cy="11" r="1" fill={stroke} />
					<circle cx="13.75" cy="11" r="1" fill={stroke} />
					<path
						d="M10.25 14.75c1.1.8 2.4.8 3.5 0"
						stroke={stroke}
						strokeWidth="2.2"
						strokeLinecap="round"
						strokeLinejoin="round"
					/>
				</svg>
			);
		default:
			return (
				<svg width="10" height="10" viewBox="0 0 24 24" fill="none">
					<rect
						x="3"
						y="5"
						width="18"
						height="11"
						rx="5.5"
						stroke={stroke}
						strokeWidth="2.2"
						strokeLinecap="round"
						strokeLinejoin="round"
					/>
					<path
						d="M7 5 5.5 1.5M17 5l1.5-3.5"
						stroke={stroke}
						strokeWidth="2.2"
						strokeLinecap="round"
						strokeLinejoin="round"
					/>
					<rect x="7" y="9" width="3.5" height="3" rx="1" stroke={stroke} strokeWidth="2.2" />
					<rect x="13.5" y="9" width="3.5" height="3" rx="1" stroke={stroke} strokeWidth="2.2" />
					<path
						d="M10.5 10.5h3"
						stroke={stroke}
						strokeWidth="2.2"
						strokeLinecap="round"
						strokeLinejoin="round"
					/>
					<path
						d="M9 19v3l3-1.5zM15 19v3l-3-1.5z"
						stroke={stroke}
						strokeWidth="2.2"
						strokeLinecap="round"
						strokeLinejoin="round"
					/>
				</svg>
			);
	}
};

export type SubagentVisualState = "permission" | "question" | "working" | "done" | "error";

/**
 * 16×16 circular SwarmFace avatar for a subagent living inside an agent chat.
 * Circle shape distinguishes subagents from pane-level rounded squares; colour
 * identifies the subagent; ring colour conveys live state.
 */
export const SwarmFaceAvatar: FC<{
	subagentId: string;
	state: SubagentVisualState;
}> = ({ subagentId, state }) => {
	const hash = hashString(subagentId);
	const palette = SWARM_PALETTES[hash % SWARM_PALETTES.length]!;
	const isDone = state === "done";

	if (isDone) {
		return (
			<span
				aria-hidden
				data-subagent-state="done"
				className="bg-muted/80 text-muted-foreground flex size-4 shrink-0 items-center justify-center rounded-full"
			>
				<SwarmMonsterSvg variant={hash} stroke="currentColor" />
			</span>
		);
	}

	const stateRingClass =
		state === "question"
			? "border-info"
			: state === "permission"
				? "border-warning"
				: state === "error"
					? "border-destructive"
					: palette.ringClass;

	return (
		<span
			aria-hidden
			data-subagent-state={state}
			className={cn(
				"flex size-4 shrink-0 items-center justify-center rounded-full border-[1.5px]",
				palette.surfaceClass,
				stateRingClass,
			)}
		>
			<SwarmMonsterSvg variant={hash} stroke="currentColor" />
		</span>
	);
};
