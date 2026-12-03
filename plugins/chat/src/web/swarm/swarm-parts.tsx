import { BotIcon } from "lucide-react";

import { Avatar, AvatarBadge, AvatarFallback } from "@kilo-desktop/ui/components/avatar";
import { cn } from "@kilo-desktop/ui/lib/utils";

import { monsterOf } from "./swarm-monsters";

export type AvatarStatus = "working" | "waiting" | "needs-you" | "failed" | "done";

const STATUS_DOT: Record<Exclude<AvatarStatus, "done">, string> = {
	working: "bg-success",
	waiting: "bg-muted-foreground",
	"needs-you": "bg-foreground",
	failed: "bg-destructive",
};

/**
 * An agent's round badge, drawn like the transcript's tool icons: a worker
 * shows its monster in its colour while it works, and in the muted grey of a
 * settled tool once done; the main agent shows the agent icon its tab uses.
 * In an {@link AvatarGroup} it overlaps its neighbours the way tool icons do.
 */
export function AgentAvatar({
	name,
	color,
	size = "md",
	done = false,
	status,
	selected = false,
	className,
}: {
	readonly name: string;
	readonly color: string;
	readonly size?: "sm" | "md";
	/** A worker that stopped: its monster turns grey. */
	readonly done?: boolean;
	/** Optional status dot rendered via shadcn AvatarBadge on the bottom-right corner. */
	readonly status?: AvatarStatus | undefined;
	/** Highlights the avatar when its agent pane is focused or filtered. */
	readonly selected?: boolean;
	readonly className?: string;
}) {
	const monster = monsterOf(color);
	const Icon = monster?.Icon ?? BotIcon;
	const dotClass = status && status !== "done" ? STATUS_DOT[status] : undefined;
	return (
		<Avatar
			aria-hidden
			className={cn(
				size === "sm" ? "size-5" : "size-6.5",
				selected && "ring-[1.5px] ring-foreground ring-offset-1 ring-offset-(--pane-surface)",
				className,
			)}
			data-monster={monster?.name}
			data-done={done || undefined}
			data-status={status}
			title={name}
		>
			<AvatarFallback
				className={cn(
					"border-2",
					monster && !done ? monster.circleClassName : "border-transparent",
				)}
			>
				<Icon className={size === "sm" ? "size-3" : "size-3.5"} />
			</AvatarFallback>
			{dotClass ? (
				<AvatarBadge
					className={cn(size === "sm" ? "size-2" : "size-2.5", "ring-(--pane-surface)", dotClass)}
				/>
			) : null}
		</Avatar>
	);
}

/** A name with its color dot, for recipients and picker entries. */
export function ColorName({
	name,
	color,
}: {
	readonly name: string;
	readonly color?: string | undefined;
}) {
	return (
		<span className="inline-flex min-w-0 items-center gap-1.5">
			{color ? (
				<span
					aria-hidden
					className="size-2 shrink-0 rounded-full"
					style={{ backgroundColor: color }}
				/>
			) : null}
			<span className="truncate">{name}</span>
		</span>
	);
}
