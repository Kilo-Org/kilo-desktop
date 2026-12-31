import type { ComponentProps } from "react";
import { CheckIcon, type LucideIcon } from "lucide-react";

import { Tooltip, TooltipContent, TooltipTrigger } from "@kilo-desktop/ui/components/tooltip";
import { useCopyConfirmation, type WriteText } from "@kilo-desktop/ui/hooks/use-copy-to-clipboard";
import { cn } from "@kilo-desktop/ui/lib/utils";

interface CopyLabelProps extends Omit<
	ComponentProps<"button">,
	"value" | "children" | "onClick" | "onError" | "aria-label"
> {
	/** The text shown next to the icon, and what a click copies. */
	readonly value: string;
	readonly icon: LucideIcon;
	/** The host clipboard writer, e.g. the kernel clipboard domain's `writeText`. */
	readonly writeText: WriteText;
	/** The accessible name before a copy, e.g. "Branch main"; `Copied <value>` after it. */
	readonly label: string;
	readonly onError?: ((error: Error) => void) | undefined;
}

/**
 * A footer's icon-and-text label (a worktree or branch name) that copies its
 * text when either half is clicked, confirming with a check mark and a
 * "Copied" tooltip. Relies on an ancestor `TooltipProvider` (the shell's).
 */
export function CopyLabel({
	value,
	icon: Icon,
	writeText,
	label,
	onError,
	className,
	...props
}: CopyLabelProps) {
	const [isCopied, copyToClipboard] = useCopyConfirmation(writeText, { value, onError });
	return (
		<Tooltip>
			<TooltipTrigger
				// The tooltip carries the confirmation, so a click must not close it.
				closeOnClick={false}
				render={
					<button
						type="button"
						{...props}
						// The value is visible text, so it stays in the name while confirming.
						aria-label={isCopied ? `Copied ${value}` : label}
						className={cn(
							"text-foreground/70 hover:text-foreground focus-visible:ring-ring/50 -mx-1 flex h-7 min-w-0 items-center gap-1.5 rounded-md px-1 text-xs transition-[color,background-color,transform] duration-150 outline-none select-none hover:bg-(color:--ghost-hover) focus-visible:ring-2 focus-visible:ring-inset active:scale-[0.98] motion-reduce:transition-none motion-reduce:active:scale-100",
							className,
						)}
						onClick={() => copyToClipboard(value)}
						// A click copies: it must not focus the label or start a selection.
						onMouseDown={(event) => event.preventDefault()}
					/>
				}
			>
				{isCopied ? (
					<CheckIcon
						className="text-foreground/70 animate-in fade-in zoom-in-50 size-3 shrink-0 duration-200"
						aria-hidden
					/>
				) : (
					<Icon className="text-foreground/40 size-3 shrink-0" aria-hidden />
				)}
				<span className="truncate">{value}</span>
			</TooltipTrigger>
			<TooltipContent className="break-all">{isCopied ? "Copied" : `Copy ${value}`}</TooltipContent>
		</Tooltip>
	);
}
