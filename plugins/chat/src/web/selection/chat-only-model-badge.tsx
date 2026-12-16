import { TriangleAlertIcon } from "lucide-react";
import type { FC } from "react";

import { useDomainObject } from "@kilo-desktop/kernel/web";
import { Navigation } from "@kilo-desktop/plugin-shell/contracts";
import { Popover, PopoverContent, PopoverTrigger } from "@kilo-desktop/ui/components/popover";

import type { ComposerActionImplementation } from "../../contracts";
import {
	isChatOnlyModel,
	isLockedChatOnlyModel,
	useOptionalChatModelSelection,
} from "./ChatModelSelectionContext";

/**
 * Next to the model chip while the selected model is one its model source
 * serves without tools: an amber "Chat only" badge whose card says why. A
 * model whose coding tools are turned off gets a link to turn them on (the
 * source's own deep link, else its settings section); one that cannot call
 * tools has nothing to change, so its card offers no action. The badge is its
 * own button, outside the chip's, so it opens on hover, click, tap or Enter
 * and its link is reachable by keyboard.
 */
export const ChatOnlyModelBadge: FC = () => {
	const selection = useOptionalChatModelSelection();
	const navigation = useDomainObject(Navigation);
	const model = selection?.model;
	const source = selection?.modelSource;
	if (!source || !model || !isChatOnlyModel(source, model)) return null;
	const locked = isLockedChatOnlyModel(source, model);
	const { openModelSettings, settingsSection } = source;
	const turnOnTools = locked
		? undefined
		: openModelSettings
			? () => openModelSettings(model.modelID)
			: navigation && settingsSection
				? () => navigation.methods.openSettings({ section: settingsSection })
				: undefined;
	return (
		<Popover>
			<PopoverTrigger
				openOnHover
				className="bg-warning/15 text-warning focus-visible:ring-ring inline-flex h-5 shrink-0 items-center gap-1 self-center rounded-sm px-1.5 text-xs font-medium outline-none focus-visible:ring-2"
				data-qa-id="composer-chat-only-badge"
			>
				<TriangleAlertIcon aria-hidden className="size-3" />
				Chat only
			</PopoverTrigger>
			<PopoverContent side="top" className="gap-1" data-qa-id="composer-chat-only-card">
				<p className="font-medium">This model can only chat</p>
				<p className="text-muted-foreground text-xs whitespace-normal">
					{locked
						? "It doesn’t support tool calling, so it can’t edit files or run commands."
						: "Coding tools are turned off for this model, so it can’t edit files or run commands."}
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
			</PopoverContent>
		</Popover>
	);
};

export const chatOnlyModelAction: ComposerActionImplementation = {
	kind: "view",
	Component: ChatOnlyModelBadge,
};
