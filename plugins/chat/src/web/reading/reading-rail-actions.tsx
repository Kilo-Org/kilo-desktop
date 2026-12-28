import { useAuiState } from "@assistant-ui/react";
import { BookOpenIcon } from "lucide-react";
import { createContext, use, useLayoutEffect, useState, type FC } from "react";

import type { Contribution } from "@kilo-desktop/kernel";
import {
	RenderContribution,
	useContextKey,
	useExtensions,
	useKernel,
} from "@kilo-desktop/kernel/web";
import {
	FocusRail,
	FocusRailButton,
	type FocusRailTarget,
} from "@kilo-desktop/ui/components/reading/focus-rail";

import {
	CHAT_PLUGIN_ID,
	ReadingRailAction,
	type ReadingRailActionButton,
	type ReadingRailActionContext,
	type ReadingRailActionStateProps,
} from "../../contracts";
import { replySurfaces } from "../saved/saved-anchor";
import { finalAnswerText } from "../thread/answer-text";
import { chatTargetOf } from "./chat-focus";
import { useChatReading } from "./chat-reading";
import { TOGGLE_FOCUS } from "./reading-ui";
import type { EnterTranscriptFocus } from "./reply-focus";
import { useShortcutLabel } from "./use-shortcut-label";

const EnterReading = createContext<EnterTranscriptFocus | null>(null);

export const ReadFromHere: FC<ReadingRailActionStateProps> = ({ children }) => {
	const enter = use(EnterReading);
	const shortcut = useShortcutLabel(TOGGLE_FOCUS);
	return children({
		icon: BookOpenIcon,
		iconOnly: true,
		...(shortcut ? { shortcut } : {}),
		run: ({ messageId, blockIndex }) =>
			enter?.("rail", { kind: "reply", messageId, block: blockIndex }),
	});
};

const RailItem: FC<{
	contribution: Contribution<typeof ReadingRailAction>;
	context: ReadingRailActionContext;
	dismiss: () => void;
}> = ({ contribution, context, dismiss }) => {
	const kernel = useKernel();
	const Button = contribution.implementation?.Button;
	const draw = (button: ReadingRailActionButton) => {
		const run = button.run ?? contribution.implementation?.run;
		if (button.hidden || !run) return null;
		const Icon = button.icon;
		const invoke = async () => {
			try {
				await run(context);
			} catch (error) {
				kernel.kernelSdk.logger.error(`Reading rail action "${contribution.key}" failed`, error);
			}
		};
		return (
			<FocusRailButton
				title={button.label ?? contribution.metadata.title}
				icon={Icon ? <Icon className="size-3.5" /> : null}
				iconOnly={Boolean(Icon && button.iconOnly)}
				disabled={button.disabled}
				shortcut={button.shortcut}
				qaId={
					contribution.pluginId === CHAT_PLUGIN_ID && contribution.id === "read-from-here"
						? "chat-focus-rail-button"
						: `chat-focus-rail-${contribution.pluginId}.${contribution.id}`
				}
				onClick={() => {
					void invoke();
					dismiss();
				}}
			/>
		);
	};
	return Button ? <Button context={context}>{draw}</Button> : draw({});
};

function textOf(elements: readonly HTMLElement[]) {
	return elements.map((element) => element.textContent).join("");
}

function replyText(message: Element | null, target: FocusRailTarget, cached?: string) {
	return {
		message,
		target,
		renderedText: cached ?? (message ? textOf(replySurfaces(message)) : ""),
		blockText: textOf(target.block.elements),
	};
}

function RailActions({ target, dismiss }: { target: FocusRailTarget; dismiss: () => void }) {
	const reading = useChatReading();
	const contributions = useExtensions(ReadingRailAction);
	const reply = chatTargetOf(target.block);
	const message = target.surface.closest("[data-message-id]");
	const [text, setText] = useState(() => replyText(message, target));
	// Streaming can change text without resizing the block. Observe only the active
	// reply and reuse its text as the pointer moves between paragraphs.
	useLayoutEffect(() => {
		if (!message) return;
		const observer = new MutationObserver(() => setText(replyText(message, target)));
		observer.observe(message, { subtree: true, childList: true, characterData: true });
		return () => observer.disconnect();
	}, [message, target]);
	const messageId = reply?.kind === "reply" ? reply.messageId : null;
	const markdown = useAuiState((s) => {
		const answer = s.thread.messages.find((m) => m.id === messageId);
		return answer?.role === "assistant" ? finalAnswerText(answer.content) : "";
	});
	if (text.message !== message || text.target !== target) {
		setText(replyText(message, target, text.message === message ? text.renderedText : undefined));
		return null;
	}
	if (!reading || !message || reply?.kind !== "reply") return null;
	const context: ReadingRailActionContext = Object.freeze({
		surface: "chat",
		workSessionId: reading.workSessionId,
		chatId: reading.chatId,
		messageId: reply.messageId,
		blockIndex: reply.block,
		blockText: text.blockText,
		markdown,
		renderedText: text.renderedText,
	});
	return contributions.map((contribution) => (
		<RenderContribution
			key={contribution.key}
			contribution={contribution}
			props={{ contribution, context, dismiss }}
			select={() => RailItem}
		/>
	));
}

export const TranscriptFocusRail: FC<{
	column: HTMLElement | null;
	enter: EnterTranscriptFocus;
}> = ({ column, enter }) => {
	const secondary = useContextKey("kernel/secondaryWindow");
	const reading = useChatReading();
	if (secondary || !reading) return null;
	return (
		<EnterReading value={enter}>
			<FocusRail
				host={column}
				placement="outside"
				qaId="chat-focus-rail"
				surfaceSelector='[data-reading-surface="reply"]'
				renderActions={(target, dismiss) => <RailActions target={target} dismiss={dismiss} />}
			/>
		</EnterReading>
	);
};
