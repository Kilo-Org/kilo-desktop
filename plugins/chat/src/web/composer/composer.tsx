import { ArrowUpIcon, SquareIcon } from "lucide-react";
import { useEffect, useRef, useState, type DragEvent, type FC, type FormEvent } from "react";

import { Button } from "@kilo-desktop/ui/components/button";
import {
	PromptInput,
	PromptInputBody,
	PromptInputFooter,
	PromptInputTools,
} from "@kilo-desktop/ui/components/prompt-input";
import { Spinner } from "@kilo-desktop/ui/components/spinner";

import { useApprovePlan } from "../plan/use-approve-plan";
import { useChatThread, useComposerDraft, useThreadRunning } from "../runtime/chat-thread-context";
import { useChatAgentSelection } from "../selection/ChatAgentSelectionContext";
import { cycleCatalogAgent, OPTIMISTIC_AGENT_CATALOG } from "../selection/agent-catalog";
import {
	useRunTypedClientSlashCommand,
	useSlashCommands,
} from "../slash-commands/client-slash-commands";
import { kiloSlashFormatter } from "../slash-commands/use-kilo-slash-formatter";
import { ComposerSubagentStrip } from "../subagents/ComposerSubagentStrip";
import { useSubagentActivity } from "../subagents/SubagentActivityContext";
import { ComposerTaskList } from "../tasks/ComposerTaskList";
import { ComposerQueue } from "../thread/composer-queue";
import { TooltipIconButton } from "../thread/tooltip-icon-button";
import { ComposerActionSlotView, useComposerContext } from "./composer-actions";
import { ComposerAttachments } from "./composer-attachments";
import { canSendDraft, isDraftEmpty } from "./composer-draft";
import { useComposerDragResize } from "./composer-height/use-composer-drag-resize";
import { ComposerResizeHandle } from "./composer-resize-handle";
import { ComposerEditable, ComposerEditorProvider } from "./editor/composer-editor";
import { KiloSlashTrigger } from "./kilo-slash-trigger";
import { combineFormatters, composerPlaceholder, createMentionFormatter } from "./mention-codec";
import { MentionIconsContext, mentionIcons } from "./mention-icons";
import { MentionTriggers, useMentionSources } from "./mention-triggers";

const isMentionType = (type: string) => type.startsWith("m_");

const hasFiles = (event: DragEvent) => event.dataTransfer.types.includes("Files");

/**
 * The composer: queued prompts, attachments, the rich input with its `/` and
 * mention menus, the `composer-action` controls and send / queue / stop, on
 * the pane's thread (`ChatThreadController`). Shift+Tab cycles the agent, as
 * origin's did. While the plan follow-up is pending, sending refines the plan
 * instead (Approve is on the plan card).
 */
export const Composer: FC<{ isDraft: boolean }> = ({ isDraft }) => (
	<ComposerEditorProvider>
		<ComposerForm isDraft={isDraft} />
	</ComposerEditorProvider>
);

const ComposerForm: FC<{ isDraft: boolean }> = ({ isDraft }) => {
	const thread = useChatThread();
	const draft = useComposerDraft();
	const context = useComposerContext();
	const isComposerEmpty = isDraftEmpty(draft);
	const { agent, setAgent, catalog, isCatalogPending, isCatalogError } = useChatAgentSelection();
	const inputRef = useRef<HTMLDivElement>(null);
	const inputHeight = useComposerDragResize(inputRef, !isDraft);
	const plan = useApprovePlan();
	const refining = plan.canReply;
	const [dragging, setDragging] = useState(false);

	const slash = useSlashCommands(context.directory);
	const runTypedClientCommand = useRunTypedClientSlashCommand(slash.commands);
	const sources = useMentionSources();
	// Past the hooks, so the compiler caches it on `slash.commands` and `sources`.
	const formatter = combineFormatters(
		kiloSlashFormatter(slash.commands),
		createMentionFormatter(sources),
		isMentionType,
	);
	const icons = mentionIcons(sources);
	const mentionContext = {
		workSessionId: context.workSessionId,
		directory: context.directory,
		workspaceId: context.workspaceId,
		workspaceFolders: context.workspaceFolders,
	};

	useEffect(() => {
		if (!isDraft) return;
		const active = document.activeElement;
		if (active && active !== document.body && !inputRef.current?.contains(active)) return;
		inputRef.current
			?.querySelector<HTMLElement>("[contenteditable]")
			?.focus({ preventScroll: true });
	}, [isDraft]);

	const cycleAgent = () => {
		if (isCatalogError) return false;
		const next = cycleCatalogAgent(
			catalog ?? (isCatalogPending ? OPTIMISTIC_AGENT_CATALOG : undefined),
			agent,
			1,
		);
		if (next && next !== agent) setAgent(next);
		return true;
	};

	/** Send, refine or run a typed client command; on an empty composer, send the next queued prompt now. */
	const submit = ({ fromEnter }: { fromEnter: boolean }) => {
		if (runTypedClientCommand({ fromEnter })) return;
		const current = thread.composer.getSnapshot();
		// The follow-up keeps the thread running: sending refines instead of queueing.
		if (refining) {
			if (!isDraftEmpty(current)) plan.refine();
			return;
		}
		if (fromEnter && isDraftEmpty(current)) {
			const next = thread.queue.listedItems()[0];
			if (next) thread.queue.sendNow(next.id);
			return;
		}
		thread.sendComposer();
	};

	return (
		<MentionIconsContext.Provider value={icons}>
			<form
				className="aui-composer-root relative flex w-full flex-col gap-2"
				onSubmit={(event: FormEvent<HTMLFormElement>) => {
					event.preventDefault();
					submit({ fromEnter: false });
				}}
			>
				<ComposerSubagentStrip />
				<ComposerTaskList />
				<ComposerQueue steerOnEnter={isComposerEmpty} />
				<PromptInput
					data-slot="aui_composer-shell"
					data-dragging={dragging}
					className="chat-composer-surface chat-composer-glass shadow-composer relative z-10 rounded-(--composer-radius) px-(--composer-padding) pb-(--composer-padding)"
					onDragEnter={(event) => {
						if (!hasFiles(event)) return;
						event.preventDefault();
						setDragging(true);
					}}
					onDragOver={(event) => {
						if (!hasFiles(event)) return;
						event.preventDefault();
						event.dataTransfer.dropEffect = "copy";
					}}
					onDragLeave={(event) => {
						if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
						setDragging(false);
					}}
					onDrop={(event) => {
						if (!hasFiles(event)) return;
						event.preventDefault();
						setDragging(false);
						thread.composer.addFiles(Array.from(event.dataTransfer.files));
					}}
				>
					{inputHeight.canResize ? (
						<ComposerResizeHandle
							ratio={inputHeight.ratio}
							onResize={inputHeight.setRatio}
							measureDragStart={inputHeight.measureDragStart}
						/>
					) : null}
					<ComposerAttachments />
					<PromptInputBody>
						<ComposerEditable
							ref={inputRef}
							draft={thread.composer}
							formatter={formatter}
							placeholder={composerPlaceholder(sources)}
							onEnter={() => submit({ fromEnter: true })}
							onShiftTab={cycleAgent}
							style={inputHeight.inputStyle}
							className="aui-composer-input caret-foreground max-h-32 w-full bg-transparent px-1 pt-0 pb-1 text-sm"
						/>
					</PromptInputBody>
					<KiloSlashTrigger slash={slash} formatter={formatter} />
					<MentionTriggers sources={sources} context={mentionContext} formatter={formatter} />
					<ComposerActionBar
						canSend={canSendDraft(draft)}
						isComposerEmpty={isComposerEmpty}
						refining={refining}
						refinePending={plan.submitting}
						onRefine={() => plan.refine()}
						onSend={() => submit({ fromEnter: false })}
					/>
				</PromptInput>
			</form>
		</MentionIconsContext.Provider>
	);
};

const ComposerActionBar: FC<{
	canSend: boolean;
	isComposerEmpty: boolean;
	refining: boolean;
	refinePending: boolean;
	onRefine: () => void;
	onSend: () => void;
}> = ({ canSend, isComposerEmpty, refining, refinePending, onRefine, onSend }) => {
	const thread = useChatThread();
	const isRunning = useThreadRunning();
	const { hasActiveSubagents, stopAllSubagents } = useSubagentActivity();
	const [stoppingAll, setStoppingAll] = useState(false);
	const busy = isRunning || hasActiveSubagents;
	const stop = () => void thread.cancel().catch(() => undefined);
	const stopEverything = () => {
		if (stoppingAll) return;
		// Cancelling pauses the queue; stopping the chat's tree also stops
		// subagents the transcript doesn't see as running. A repeat abort is a no-op.
		if (isRunning) stop();
		setStoppingAll(true);
		void stopAllSubagents().finally(() => setStoppingAll(false));
	};

	return (
		<PromptInputFooter className="aui-composer-action-wrapper">
			{/* Only the selectors absorb overflow; the action buttons keep their size. */}
			<PromptInputTools data-qa-id="kilo-composer-toolbar">
				<ComposerActionSlotView slot="toolbar" />
			</PromptInputTools>
			<div className="flex shrink-0 items-center gap-1.5" data-qa-id="kilo-composer-toolbar-end">
				<ComposerActionSlotView slot="toolbar-end" />
				{refining ? (
					<Button
						type="button"
						size="sm"
						className="h-7 rounded-full px-3"
						disabled={isComposerEmpty || refinePending}
						data-qa-id="kilo-composer-refine"
						aria-label="Refine plan"
						onClick={onRefine}
					>
						{refinePending ? <Spinner data-icon="inline-start" aria-hidden="true" /> : null}
						Refine
					</Button>
				) : null}
				{(!refining || hasActiveSubagents) && busy ? (
					<>
						{!refining && !isComposerEmpty ? (
							<Button
								type="button"
								variant="default"
								size="sm"
								className="h-7 rounded-full px-3"
								aria-label="Add message to queue"
								data-qa-id="kilo-composer-queue-submit"
								disabled={!canSend}
								onClick={onSend}
							>
								Queue
							</Button>
						) : null}
						<TooltipIconButton
							tooltip="Stop generating"
							type="button"
							variant={!hasActiveSubagents && !isComposerEmpty ? "outline" : "default"}
							size="icon"
							className="aui-composer-cancel size-7 rounded-full"
							aria-label="Stop generating"
							data-qa-id="kilo-composer-stop"
							disabled={hasActiveSubagents ? stoppingAll : !isRunning}
							onClick={hasActiveSubagents ? stopEverything : stop}
						>
							<SquareIcon className="size-3.5 fill-current" />
						</TooltipIconButton>
					</>
				) : null}
				{!refining && !busy ? (
					<TooltipIconButton
						tooltip="Send message"
						side="bottom"
						type="button"
						variant="default"
						size="icon"
						className="aui-composer-send bg-primary-brand text-primary-brand-foreground border-primary-brand-edge hover:bg-primary-brand/85 size-7 rounded-full"
						aria-label="Send message"
						data-qa-id="kilo-composer-send"
						disabled={!canSend}
						onClick={onSend}
					>
						<ArrowUpIcon className="aui-composer-send-icon size-4.5" />
					</TooltipIconButton>
				) : null}
			</div>
		</PromptInputFooter>
	);
};
