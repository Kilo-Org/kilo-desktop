import { GalleryHorizontalIcon } from "lucide-react";
import type { ComponentType, FC } from "react";

import type { Arrangement } from "@kilo-desktop/pane-layout";
import { Button } from "@kilo-desktop/ui/components/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@kilo-desktop/ui/components/tooltip";

export interface PaneSessionArrangementOption {
	readonly id: string;
	readonly title: string;
	readonly activeHint?: string;
	readonly icon: ComponentType<{
		className?: string;
		"data-qa-id"?: string;
		"aria-hidden"?: boolean;
	}>;
	readonly qaId?: string;
	readonly iconQaId?: string;
	readonly hintQaId?: string;
}

const DEFAULT_OPTIONS: readonly PaneSessionArrangementOption[] = [
	{
		id: "carousel",
		title: "Carousel",
		activeHint: "Carousel · Shift + scroll to pan",
		icon: GalleryHorizontalIcon,
		qaId: "chat-pane-arrangement",
		iconQaId: "chat-pane-arrangement-carousel",
		hintQaId: "chat-pane-carousel-hint",
	},
];

export const PaneSessionChrome: FC<{
	arrangement: Arrangement;
	defaultArrangement?: Arrangement;
	arrangements?: readonly PaneSessionArrangementOption[];
	onArrangementChange: (arrangement: Arrangement) => void;
}> = ({
	arrangement,
	defaultArrangement = "tiles",
	arrangements = DEFAULT_OPTIONS,
	onArrangementChange,
}) => (
	<>
		{arrangements.map((option) => {
			const active = arrangement === option.id;
			const Icon = option.icon;
			return (
				<Tooltip key={option.id}>
					<TooltipTrigger
						render={
							<Button
								type="button"
								variant="ghost"
								size="icon-sm"
								className="aria-pressed:bg-muted aria-pressed:text-foreground [-webkit-app-region:no-drag]"
								aria-label={option.title}
								aria-pressed={active}
								data-qa-id={option.qaId ?? `chat-pane-arrangement-${option.id}`}
								onClick={() => onArrangementChange(active ? defaultArrangement : option.id)}
							/>
						}
					>
						<Icon
							className="size-3.5"
							data-qa-id={option.iconQaId ?? `chat-pane-arrangement-icon-${option.id}`}
							aria-hidden
						/>
					</TooltipTrigger>
					<TooltipContent
						side="bottom"
						data-qa-id={option.hintQaId ?? `chat-pane-arrangement-hint-${option.id}`}
					>
						{active ? (option.activeHint ?? option.title) : option.title}
					</TooltipContent>
				</Tooltip>
			);
		})}
	</>
);
