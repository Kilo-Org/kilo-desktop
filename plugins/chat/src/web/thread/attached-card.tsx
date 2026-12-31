import { AttachmentPrimitive, useAui } from "@assistant-ui/react";
import { FileTextIcon, XIcon } from "lucide-react";
import type { FC } from "react";

import { RenderContribution, useExtensions } from "@kilo-desktop/kernel/web";
import {
	Popover,
	PopoverContent,
	PopoverHeader,
	PopoverTitle,
	PopoverTrigger,
} from "@kilo-desktop/ui/components/popover";
import { cn } from "@kilo-desktop/ui/lib/utils";

import {
	AttachmentCard,
	type AttachedCard,
	type AttachmentCardDetailsProps,
	type AttachmentCardImplementation,
} from "../../contracts";
import { TooltipIconButton } from "./tooltip-icon-button";

const selectDetails = (implementation: AttachmentCardImplementation) => implementation.Details;

/**
 * An attachment drawn as a card. Opening it shows exactly what the agent
 * gets, so the person can check text that came from elsewhere before sending.
 */
export const AttachedCardTile: FC<{ card: AttachedCard }> = ({ card }) => {
	const isComposer = useAui().attachment.source !== "message";
	const contribution = useExtensions(AttachmentCard).find(({ key }) => key === card.kind);
	const Icon = contribution?.implementation?.icon ?? FileTextIcon;
	const label = contribution?.metadata.title ?? "Attachment";
	return (
		<AttachmentPrimitive.Root
			className={cn(
				"aui-attachment-root relative w-96 max-w-full min-w-0 shrink-0",
				isComposer && "animate-in fade-in-0 zoom-in-95 duration-200 motion-reduce:animate-none",
			)}
		>
			<Popover>
				<PopoverTrigger
					data-qa-id="chat-attached-card"
					aria-label={`${label}: ${card.title}`}
					className={cn(
						"bg-muted hover:bg-state-hover focus-visible:ring-ring/50 border-border-subtle flex w-full min-w-0 items-start gap-2.5 rounded-[calc(var(--composer-radius,1rem)-var(--composer-padding,0.5rem))] border p-2.5 text-left text-sm outline-none focus-visible:ring-3",
						isComposer && "pr-8",
					)}
				>
					<Icon className="text-muted-foreground mt-0.5 size-4 shrink-0" />
					<span className="flex min-w-0 flex-1 flex-col gap-1">
						<span className="text-foreground truncate font-medium">{card.title}</span>
						{contribution ? (
							<RenderContribution<AttachmentCardDetailsProps>
								contribution={contribution}
								props={{ data: card.data }}
								select={selectDetails}
							/>
						) : null}
					</span>
				</PopoverTrigger>
				<PopoverContent side="top" align="start" className="w-96 max-w-(--available-width)">
					<PopoverHeader>
						<PopoverTitle>What the agent gets</PopoverTitle>
					</PopoverHeader>
					<div
						data-qa-id="chat-attached-card-text"
						className="text-muted-foreground max-h-80 overflow-y-auto overscroll-contain wrap-anywhere whitespace-pre-wrap select-text"
					>
						{card.text}
					</div>
				</PopoverContent>
			</Popover>
			{isComposer ? (
				<AttachmentPrimitive.Remove
					render={
						<TooltipIconButton
							tooltip={`Remove ${label.toLocaleLowerCase()}`}
							className="text-muted-foreground absolute end-1.5 top-1.5 size-5 rounded-full after:absolute after:-inset-1.5"
							side="top"
						/>
					}
				>
					<XIcon className="size-3" />
				</AttachmentPrimitive.Remove>
			) : null}
		</AttachmentPrimitive.Root>
	);
};
