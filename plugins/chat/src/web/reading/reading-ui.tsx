import { use, type FC, type ReactNode } from "react";

import { TOGGLE_READING_MODE_COMMAND } from "@kilo-desktop/plugin-work-sessions/contracts";
import { FocusRail, type FocusRailTarget } from "@kilo-desktop/ui/components/reading/focus-rail";

import { TurnWorkFoldContext } from "../tools/turn-work-fold-context";
import { replyBlocks, type ChatFocusTarget } from "./chat-focus";
import { useChatReading } from "./chat-reading";
import { useShortcutLabel } from "./use-shortcut-label";

/**
 * A reply's answer text marked as a reading surface so the paragraph rail and
 * saved-text highlights find its blocks. Normal chat panes use standard App
 * Appearance; Reading Mode preferences apply only inside the Reading Mode take-over.
 */
export const ReplyTextSurface: FC<{ children: ReactNode }> = ({ children }) => {
	const inFold = use(TurnWorkFoldContext);
	if (inFold) return children;
	return <div data-reading-surface="reply">{children}</div>;
};

/** "Read from here" beside a pane's hovered paragraph; hidden in pop-out windows. */
export const PaneFocusRail: FC<{
	host: HTMLElement | null;
	onFocusFrom: (target: FocusRailTarget) => void;
	placement?: "inside" | "outside";
}> = ({ host, onFocusFrom, placement = "inside" }) => {
	const shortcut = useShortcutLabel(TOGGLE_READING_MODE_COMMAND);
	if (!useChatReading()?.pane) return null;
	return (
		<FocusRail
			host={host}
			onFocusFrom={onFocusFrom}
			placement={placement}
			{...(shortcut ? { shortcut } : {})}
			qaId="chat-focus-rail"
		/>
	);
};

/** The reply target a rail click means: the hovered block within its reply. */
export function replyTargetFromRail(target: FocusRailTarget): ChatFocusTarget | null {
	const first = target.block.elements[0];
	const message = first?.closest<HTMLElement>("[data-message-id]");
	const messageId = message?.dataset.messageId;
	if (!message || !messageId) return null;
	const block = replyBlocks(message).findIndex((candidate) => candidate.elements[0] === first);
	return { kind: "reply", messageId, block: Math.max(0, block) };
}
