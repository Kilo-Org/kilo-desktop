import { TriangleAlertIcon } from "lucide-react";
import type { FC, SyntheticEvent } from "react";

import { useDomainObject } from "@kilo-desktop/kernel/web";
import { Navigation } from "@kilo-desktop/plugin-shell/contracts";
import {
	PreviewCard,
	PreviewCardContent,
	PreviewCardTrigger,
} from "@kilo-desktop/ui/components/preview-card";

import { isChatOnlyModel, useChatModelSelection } from "./ChatModelSelectionContext";

// The card is portaled, but React events still bubble to the model chip's
// trigger button; without this a click inside the card opens the picker.
const keepFromChip = (event: SyntheticEvent) => event.stopPropagation();

/**
 * On the model chip while the selected model is one its model source serves
 * without tools: an amber "Chat only" badge whose hover card says why and
 * links to the model's coding tools (the source's own deep link, else its
 * settings section). The badge sits inside the chip's button, so keyboard and
 * screen-reader users get the chip's aria-label instead of the card.
 */
export const ChatOnlyModelBadge: FC = () => {
	const { model, modelSource: source } = useChatModelSelection();
	const navigation = useDomainObject(Navigation);
	if (!source || !model || !isChatOnlyModel(source, model)) return null;
	const { openModelSettings, settingsSection } = source;
	const turnOnTools = openModelSettings
		? () => openModelSettings(model.modelID)
		: navigation && settingsSection
			? () => navigation.methods.openSettings({ section: settingsSection })
			: undefined;
	return (
		<PreviewCard>
			<PreviewCardTrigger
				render={<span />}
				className="bg-warning/15 text-warning inline-flex h-5 shrink-0 items-center gap-1 rounded-sm px-1.5 text-xs font-medium"
				data-qa-id="composer-chat-only-badge"
			>
				<TriangleAlertIcon aria-hidden className="size-3" />
				Chat only
			</PreviewCardTrigger>
			<PreviewCardContent
				side="top"
				className="gap-1"
				onClick={keepFromChip}
				onPointerDown={keepFromChip}
				onMouseDown={keepFromChip}
				data-qa-id="composer-chat-only-card"
			>
				<p className="font-medium">This local model can only chat</p>
				<p className="text-muted-foreground text-xs whitespace-normal">
					Coding tools are turned off for this local model, so it can&rsquo;t edit files or run
					commands.
				</p>
				{turnOnTools ? (
					<button
						type="button"
						className="text-foreground w-fit text-xs underline underline-offset-2"
						onClick={() => void turnOnTools().catch(() => undefined)}
						data-qa-id="composer-chat-only-turn-on-tools"
					>
						Turn on coding tools
					</button>
				) : null}
			</PreviewCardContent>
		</PreviewCard>
	);
};
