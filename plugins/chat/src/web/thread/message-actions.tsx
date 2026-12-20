import { ActionBarMorePrimitive, useAuiState } from "@assistant-ui/react";
import { createContext, useContext, useEffect, useState, type FC } from "react";

import type { Contribution } from "@kilo-desktop/kernel";
import { RenderContribution, useExtensions, useKernel } from "@kilo-desktop/kernel/web";
import { Button } from "@kilo-desktop/ui/components/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@kilo-desktop/ui/components/tooltip";
import { menuRow, menuRowDisabled } from "@kilo-desktop/ui/lib/menu-styles";
import { cn } from "@kilo-desktop/ui/lib/utils";

import {
	MessageAction,
	type MessageActionButton,
	type MessageActionContext,
	type MessageActionSlot,
} from "../../contracts";
import { useOptionalOpenCodeSession } from "../runtime/use-optional-opencode-runtime-extras";
import { useChatMarkdownContext } from "./chat-markdown";
import { TooltipIconButton } from "./tooltip-icon-button";

type ActionContribution = Contribution<typeof MessageAction>;

type MessagePart = { readonly type: string; readonly text?: string };

/**
 * The reply's final answer: its text after the last tool call. Kilo merges
 * every step of a turn into one reply, and the text a step says before its
 * tool call ("Let me check the file") is part of the work the transcript
 * folds away, not the answer. Only tool calls mark work: every step also ends
 * in a data part (`opencode-step-finish`), which comes after the answer.
 * Reasoning is never the answer.
 */
function answerText(parts: readonly MessagePart[]): string {
	const lastWork = parts.findLastIndex((part) => part.type === "tool-call");
	return parts
		.slice(lastWork + 1)
		.flatMap((part) => (part.type === "text" && part.text ? [part.text] : []))
		.join("\n\n");
}

function useMessageActionContext(): MessageActionContext {
	const workSessionId = useChatMarkdownContext()?.workSessionId ?? null;
	const chatId = useOptionalOpenCodeSession()?.id ?? null;
	const messageId = useAuiState((s) => s.message.id);
	const text = useAuiState((s) => answerText(s.message.content));
	return { workSessionId, chatId, messageId, text };
}

/** Counts the actions pinning the action bar open; see `MessageActionButton.pinned`. */
const PinContext = createContext<((delta: 1 | -1) => void) | null>(null);

/** How many of a reply's actions are pinning its action bar open, and the provider they pin through. */
export function useMessageActionPins() {
	const [pins, setPins] = useState(0);
	const [pin] = useState(() => (delta: 1 | -1) => setPins((count) => count + delta));
	return { pinned: pins > 0, pin };
}

export const MessageActionPinProvider = PinContext.Provider;

function usePinWhile(pinned: boolean | undefined) {
	const pin = useContext(PinContext);
	useEffect(() => {
		if (!pinned || !pin) return;
		pin(1);
		return () => pin(-1);
	}, [pinned, pin]);
}

function runAction(
	contribution: ActionContribution,
	button: MessageActionButton,
	context: MessageActionContext,
	execute: (command: string, args: unknown) => unknown,
) {
	if (button.run) return button.run();
	const run = contribution.implementation?.run;
	if (run) return void run(context);
	const command = contribution.metadata.command;
	if (command) void execute(command, context);
}

interface DrawProps {
	readonly contribution: ActionContribution;
	readonly context: MessageActionContext;
	readonly button: MessageActionButton;
}

const BarButton: FC<DrawProps> = ({ contribution, context, button }) => {
	const kernel = useKernel();
	usePinWhile(!button.hidden && button.pinned);
	if (button.hidden) return null;
	const Icon = button.icon;
	const label = button.ariaLabel ?? contribution.metadata.title;
	const run = () =>
		runAction(contribution, button, context, (command, args) =>
			kernel.commands.execute(command, args),
		);
	if (!Icon) {
		return (
			<Tooltip disableHoverablePopup>
				<TooltipTrigger
					render={
						<Button
							variant="ghost"
							size="xs"
							aria-label={label}
							aria-pressed={button.pressed}
							disabled={button.disabled}
							data-qa-id={`chat-message-action-${contribution.id}`}
							className="aui-button-icon active:scale-90"
							onClick={run}
						/>
					}
				>
					{label}
				</TooltipTrigger>
				<TooltipContent side="bottom" className="pointer-events-none">
					{button.tooltip ?? label}
				</TooltipContent>
			</Tooltip>
		);
	}
	return (
		<TooltipIconButton
			tooltip={button.tooltip ?? label}
			aria-label={label}
			aria-pressed={button.pressed}
			disabled={button.disabled}
			data-qa-id={`chat-message-action-${contribution.id}`}
			onClick={run}
		>
			<Icon className="size-3.5" />
		</TooltipIconButton>
	);
};

const MoreItem: FC<DrawProps> = ({ contribution, context, button }) => {
	const kernel = useKernel();
	if (button.hidden) return null;
	const Icon = button.icon;
	return (
		<ActionBarMorePrimitive.Item
			disabled={button.disabled}
			aria-label={button.ariaLabel}
			data-qa-id={`chat-message-action-${contribution.id}`}
			className={cn(
				"aui-action-bar-more-item hover:bg-accent hover:text-accent-foreground focus:bg-accent focus:text-accent-foreground",
				menuRow,
				menuRowDisabled,
			)}
			onSelect={() =>
				runAction(contribution, button, context, (command, args) =>
					kernel.commands.execute(command, args),
				)
			}
		>
			{Icon ? <Icon /> : null}
			{button.label ?? contribution.metadata.title}
		</ActionBarMorePrimitive.Item>
	);
};

const DRAW: Record<MessageActionSlot, FC<DrawProps>> = { bar: BarButton, more: MoreItem };

const ContributedAction: FC<{
	contribution: ActionContribution;
	context: MessageActionContext;
}> = ({ contribution, context }) => {
	const Draw = DRAW[contribution.metadata.slot];
	const Button = contribution.implementation?.Button;
	if (!Button) return <Draw contribution={contribution} context={context} button={{}} />;
	return (
		<Button context={context}>
			{(button) => <Draw contribution={contribution} context={context} button={button} />}
		</Button>
	);
};

/** The `kilo.chat/message-action` contributions to one of a reply's slots, highest priority first. */
export const MessageActionSlotView: FC<{ slot: MessageActionSlot }> = ({ slot }) => {
	const context = useMessageActionContext();
	const contributions = useExtensions(MessageAction).filter(
		(contribution) => contribution.metadata.slot === slot,
	);
	return (
		<>
			{contributions.map((contribution) =>
				contribution.implementation ? (
					<RenderContribution
						key={contribution.key}
						contribution={contribution}
						props={{ contribution, context }}
						select={() => ContributedAction}
					/>
				) : contribution.metadata.command ? (
					<ContributedAction key={contribution.key} contribution={contribution} context={context} />
				) : null,
			)}
		</>
	);
};
