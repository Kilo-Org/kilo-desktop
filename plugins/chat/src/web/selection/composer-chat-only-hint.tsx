import { MessageSquareIcon } from "lucide-react";
import type { FC } from "react";

import { useDomainObject } from "@kilo-desktop/kernel/web";
import { Navigation } from "@kilo-desktop/plugin-shell/contracts";

import { isChatOnlyModel, useOptionalChatModelSelection } from "./ChatModelSelectionContext";

/**
 * Above the composer while the selected model is one its model source serves
 * without tools: the person learns before sending that it cannot edit files
 * or run commands, and where to turn coding tools on. A status region, so a
 * screen reader announces it when the selection changes. The settings link
 * only shows when the source names the section that holds its toggle.
 */
export const ComposerChatOnlyHint: FC = () => {
	const selection = useOptionalChatModelSelection();
	const navigation = useDomainObject(Navigation);
	const source = selection?.modelSource;
	if (!isChatOnlyModel(source, selection?.model)) return null;
	const settingsSection = source?.settingsSection;
	const openSettings = (section: string) =>
		void navigation?.methods.openSettings({ section }).catch(() => undefined);
	return (
		<div
			role="status"
			className="text-muted-foreground flex items-center gap-1.5 px-2 text-xs"
			data-qa-id="composer-chat-only-hint"
		>
			<MessageSquareIcon aria-hidden className="size-3.5 shrink-0" />
			<span className="min-w-0">Chat only: this model can&rsquo;t edit files or run commands.</span>
			{navigation && settingsSection ? (
				<button
					type="button"
					className="text-foreground shrink-0 underline-offset-2 hover:underline"
					onClick={() => openSettings(settingsSection)}
					data-qa-id="composer-chat-only-hint-settings"
				>
					Turn on Coding tools
				</button>
			) : null}
		</div>
	);
};
