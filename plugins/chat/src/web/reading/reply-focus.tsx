import {
	MessagePrimitive,
	ThreadPrimitive,
	useAuiState,
	type AssistantState,
} from "@assistant-ui/react";
import { BookOpenIcon } from "lucide-react";
import { useEffect, useRef, useState, type FC } from "react";
import { createPortal } from "react-dom";

import { TOGGLE_READING_MODE_COMMAND } from "@kilo-desktop/plugin-work-sessions/contracts";
import { Kbd } from "@kilo-desktop/ui/components/kbd";
import { usePaneReadingView, useReadablePane } from "@kilo-desktop/ui/lib/reading/pane-reading";
import { cn } from "@kilo-desktop/ui/lib/utils";

import type { MessageActionStateProps, ReplyHighlightTarget } from "../../contracts";
import { usePlanHiddenCallIds } from "../plan/use-plan-thread-projection";
import { SavedLayer } from "../saved/saved-layer";
import { MarkdownText } from "../thread/markdown-text";
import { formatTurnDuration, useTurnStartedAt } from "../thread/working-indicator";
import { createActivityGroupBy, createTurnWorkGroupBy } from "../tools/activity-grouping";
import {
	chatBlockIndex,
	chatTargetOf,
	replyBlocks,
	replyTargetNearMiddle,
	revealReplyBlock,
	type ChatFocusTarget,
} from "./chat-focus";
import { useChatReading } from "./chat-reading";
import { PaneFocusRail, replyTargetFromRail } from "./reading-ui";
import { useReplyHighlightPainter } from "./reply-highlights";
import { useShortcutLabel } from "./use-shortcut-label";

const VIEWPORT = '[data-slot="aui_thread-viewport"]';

const hasReplyText = (state: AssistantState) =>
	state.thread.messages.some(
		(message) =>
			message.role === "assistant" &&
			message.content.some((part) => part.type === "text" && Boolean(part.text.trim())),
	);

function isLastReply(state: AssistantState): boolean {
	const { messages } = state.thread;
	for (let index = messages.length - 1; index >= 0; index -= 1) {
		if (messages[index]!.role === "assistant") return messages[index]!.id === state.message.id;
	}
	return false;
}

const messageHasReplyText = (state: AssistantState) =>
	state.message.parts.some((part) => part.type === "text" && Boolean(part.text.trim()));

/**
 * Reading Mode in an agent pane's transcript: registers the pane with Reading
 * Mode and offers "Read from here" beside hovered blocks plus `ReplyFocusPortal`.
 */
export function useTranscriptReading(column: HTMLElement | null) {
	const context = useChatReading();
	const hasReply = useAuiState(hasReplyText);
	const isRunning = useAuiState((state) => state.thread.isRunning);
	const viewport = () => column?.closest(VIEWPORT) ?? null;

	const entryContext = (target: ChatFocusTarget) => {
		const message =
			target.kind === "reply"
				? viewport()?.querySelector(`[data-message-id="${CSS.escape(target.messageId)}"]`)
				: null;
		return { blockCount: message ? replyBlocks(message).length : 0, streaming: isRunning };
	};

	useReadablePane<ChatFocusTarget>(context?.pane, {
		available: hasReply,
		targetNearMiddle: () => replyTargetNearMiddle(viewport()),
		reveal: (target) => {
			if (target.kind === "reply") revealReplyBlock(viewport(), target.messageId, target.block);
		},
		entryContext,
		blockOf: (target, blocks) =>
			target.kind === "reply" ? chatBlockIndex(blocks, target) : target.block,
		targetOf: chatTargetOf,
	});

	const enter = (source: "rail" | "action-bar", target = replyTargetNearMiddle(viewport())) => {
		if (target?.kind === "reply") void context?.pane?.enter(target, source);
	};

	return { available: Boolean(context?.pane) && hasReply, enter };
}

export type EnterTranscriptFocus = ReturnType<typeof useTranscriptReading>["enter"];

/** "Read from here" beside the hovered block in the transcript column. */
export const TranscriptFocusRail: FC<{
	column: HTMLElement | null;
	enter: EnterTranscriptFocus;
}> = ({ column, enter }) => (
	<PaneFocusRail
		host={column}
		placement="outside"
		onFocusFrom={(target) => {
			const reply = replyTargetFromRail(target);
			if (reply) enter("rail", reply);
		}}
	/>
);

/**
 * Enters Reading Mode from the action bar below the very last assistant
 * message, starting at the first block of that reply.
 */
export const ReadReplyButton: FC<MessageActionStateProps> = ({ children }) => {
	const lastReply = useAuiState(isLastReply);
	const hasText = useAuiState(messageHasReplyText);
	const messageId = useAuiState((state) => state.message.id);
	const pane = useChatReading()?.pane;
	const shortcut = useShortcutLabel(TOGGLE_READING_MODE_COMMAND);
	const hidden = !pane || !lastReply || !hasText;

	const enter = () => void pane?.enter({ kind: "reply", messageId, block: 0 }, "action-bar");

	return children({
		icon: BookOpenIcon,
		ariaLabel: "Read",
		tooltip: shortcut ? (
			<>
				Read <Kbd>{shortcut}</Kbd>
			</>
		) : (
			"Read"
		),
		hidden,
		run: enter,
	});
};

/**
 * The chat, portalled into the Reading Mode take-over while this pane is being
 * read: every prompt and reply in order, starting on the entered paragraph.
 */
export const ReplyFocusPortal: FC<{ targets: readonly ReplyHighlightTarget[] }> = ({ targets }) => {
	const context = useChatReading();
	const view = usePaneReadingView(context?.pane);
	const container = view?.container ?? null;
	useReplyHighlightPainter(container, targets);
	if (!context || !container) return null;
	return createPortal(
		<SavedLayer
			saved={context.reading.saved}
			workSessionId={context.workSessionId}
			chatId={context.chatId}
			root={container}
			surface="focus"
			toastSlot={view?.toastSlot ?? null}
			canView
		>
			<ThreadPrimitive.Messages>
				{({ message }) =>
					message.role === "user" ? (
						<FocusPromptMessage />
					) : message.role === "assistant" ? (
						<FocusReplyMessage />
					) : null
				}
			</ThreadPrimitive.Messages>
		</SavedLayer>,
		container,
	);
};

/** Turns sit apart from each other; the gap follows the reading text size. */
const FOCUS_MESSAGE_CLASS = "mt-[calc(var(--focus-block-gap)*2.5)] first:mt-0";

const promptText = (state: AssistantState) =>
	state.message.parts
		.flatMap((part) => (part.type === "text" ? [part.text] : []))
		.join("\n\n")
		.trim();

/** A prompt's paragraphs, each keyed by where it starts in the prompt. */
function promptParagraphs(prompt: string): { text: string; at: number }[] {
	const paragraphs: { text: string; at: number }[] = [];
	let at = 0;
	for (const part of prompt.split(/(\n{2,})/u)) {
		if (!/^\n{2,}$/u.test(part) && part.trim()) paragraphs.push({ text: part, at });
		at += part.length;
	}
	return paragraphs;
}

/**
 * A user prompt in Reading Mode: marked with uppercase "YOU" and a vertical
 * rule, and not a reading surface so it can't be saved.
 */
const FocusPromptMessage: FC = () => {
	const paragraphs = promptParagraphs(useAuiState(promptText));
	if (paragraphs.length === 0) return null;
	return (
		<MessagePrimitive.Root
			data-qa-id="chat-focus-prompt"
			data-role="user"
			className={cn(FOCUS_MESSAGE_CLASS, "border-border border-s-2 ps-4")}
		>
			<p
				className="text-muted-foreground mb-1 font-sans text-[11px] font-semibold tracking-wider uppercase"
				aria-hidden="true"
			>
				YOU
			</p>
			<div className="aui-md whitespace-pre-wrap">
				{paragraphs.map(({ text, at }) => (
					<p key={at}>{text}</p>
				))}
			</div>
		</MessagePrimitive.Root>
	);
};

const FocusTurnWorkDivider: FC<{
	toolSteps: number;
	startedAt: number;
	completedAt: number | undefined;
}> = ({ toolSteps, startedAt, completedAt }) => {
	const [settledAt] = useState(() => Date.now());
	const duration = formatTurnDuration(Math.max(0, (completedAt ?? settledAt) - startedAt));
	const stepLabel =
		toolSteps > 0 ? `${toolSteps} tool ${toolSteps === 1 ? "step" : "steps"} hidden` : null;
	const workedLabel = duration ? `Worked for ${duration}` : null;
	const summary = [stepLabel, workedLabel].filter(Boolean).join(" · ");
	if (!summary) return null;
	return (
		<div
			aria-hidden="true"
			data-qa-id="chat-focus-turn-work"
			className="text-muted-foreground/80 my-6 flex items-center gap-3 font-sans text-xs"
		>
			<hr className="border-border-subtle flex-1" />
			<span>{summary}</span>
			<hr className="border-border-subtle flex-1" />
		</div>
	);
};

/** A reply's answer text in Reading Mode, with a subtle divider summarizing hidden tool steps. */
const FocusReplyMessage: FC = () => {
	const context = useChatReading();
	const parts = useAuiState((state) => state.message.parts);
	const messageId = useAuiState((state) => state.message.id);
	const running = useAuiState((state) => state.message.status?.type === "running");
	const turnStartedAt = useTurnStartedAt();
	const turnCompletedAt = useAuiState((state) => {
		const custom = state.message.metadata?.custom as
			| { opencode?: { originalMessage?: { time?: { completed?: unknown } } } }
			| undefined;
		const completed = custom?.opencode?.originalMessage?.time?.completed;
		return typeof completed === "number" ? completed : undefined;
	});
	const hiddenPlanCallIds = usePlanHiddenCallIds(messageId);
	const groupBy = running
		? createActivityGroupBy(parts, { hiddenPlanCallIds })
		: createTurnWorkGroupBy(parts, { hiddenPlanCallIds });
	const wasRunning = useRef(running);
	useEffect(() => {
		if (wasRunning.current && !running) context?.pane?.noteFinished();
		wasRunning.current = running;
	}, [context, running]);
	return (
		<MessagePrimitive.Root
			data-qa-id="chat-focus-reply"
			data-role="assistant"
			className={cn(FOCUS_MESSAGE_CLASS, "empty:hidden")}
		>
			<MessagePrimitive.GroupedParts indicator="never" groupBy={groupBy}>
				{({ part }) => {
					if (part.type === "group-turn-work" && "indices" in part && !running) {
						const toolSteps = part.indices.filter(
							(index) => parts[index]?.type === "tool-call",
						).length;
						return (
							<FocusTurnWorkDivider
								toolSteps={toolSteps}
								startedAt={turnStartedAt}
								completedAt={turnCompletedAt}
							/>
						);
					}
					return part.type === "text" ? (
						<div data-reading-surface="reply">
							<MarkdownText />
						</div>
					) : null;
				}}
			</MessagePrimitive.GroupedParts>
		</MessagePrimitive.Root>
	);
};
