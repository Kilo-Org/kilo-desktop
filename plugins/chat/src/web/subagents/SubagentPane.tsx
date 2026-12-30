import { ReadonlyThreadProvider, useAuiState, type ThreadMessage } from "@assistant-ui/react";
import { BotIcon, CircleAlertIcon } from "lucide-react";
import type { FC, ReactNode } from "react";

import type { DomainObjectState } from "@kilo-desktop/kernel";
import { useDomainObjectState } from "@kilo-desktop/kernel/web";
import { Chats } from "@kilo-desktop/plugin-core/contracts";
import { WorkSessions, type PaneProps } from "@kilo-desktop/plugin-work-sessions/contracts";
import { Spinner } from "@kilo-desktop/ui/components/spinner";

import { subagentPaneChildChatId, subagentPaneParentChatId } from "../../contracts";
import { PendingInteractionPrompt } from "../interactions/opencode-composer-interaction";
import { usePendingInteractions } from "../interactions/PendingInteractionsContext";
import { ChatPaneOpeners } from "../panes/chat-pane-openers";
import { ChatMirror, type ChatMirrorServices } from "../runtime/chat-mirror";
import { useOpenCodeExtrasSlice } from "../runtime/use-optional-opencode-runtime-extras";
import { ReadonlyThread } from "../thread/thread";
import { TranscriptProviders } from "../thread/transcript-scope";
import { transcriptAvailability } from "./subagent-state";
import { useThrottledValue } from "./use-throttled-value";

export const TRANSCRIPT_UPDATE_INTERVAL_MS = 100;

export const SubagentIcon: FC<{ className?: string }> = ({ className }) => (
	<BotIcon className={className} />
);

/**
 * The subagent pane: one child chat's transcript (the chat its `object`
 * names), read-only, with the prompt it is waiting on. It runs its own
 * runtime for that chat alone, so it reads neither the chat that delegated it
 * nor its siblings. The delegating chat (named in the pane, else kilo.core's
 * record of the child's parent, else the work session's first chat for
 * origin's panes) only says which workspace folders the transcript's links
 * resolve in.
 */
export function createSubagentPane(services: ChatMirrorServices): FC<PaneProps> {
	return (props) => <SubagentPane {...props} services={services} />;
}

function SubagentPane({
	workSessionId,
	pane,
	services,
}: PaneProps & { services: ChatMirrorServices }) {
	const childChatId = subagentPaneChildChatId(pane);
	const recordedParent = useDomainObjectState(Chats, (state: DomainObjectState<typeof Chats>) =>
		childChatId ? (state.chats[childChatId]?.parentId ?? null) : null,
	);
	const firstChat = useDomainObjectState(
		WorkSessions,
		(state: DomainObjectState<typeof WorkSessions>) =>
			state.workSessions.find((candidate) => candidate.id === workSessionId)?.chatIds[0] ?? null,
	);
	const parentChatId = subagentPaneParentChatId(pane) ?? recordedParent ?? firstChat ?? null;
	const workspaceFolders = useDomainObjectState(Chats, (state: DomainObjectState<typeof Chats>) =>
		parentChatId ? state.chats[parentChatId]?.workspaceFolders : undefined,
	);

	return (
		<div className="bg-pane flex h-full min-h-0 flex-col" data-qa-id="kilo-subagent-pane">
			<ChatMirror services={services} workSessionId={workSessionId} chatId={childChatId}>
				<ChatPaneOpeners workSessionId={workSessionId} chatId={childChatId}>
					<TranscriptProviders
						workSessionId={workSessionId}
						workspaceFolders={workspaceFolders ?? []}
					>
						{childChatId ? (
							<div className="flex min-h-0 flex-1 flex-col">
								<SubagentTranscript />
								<SubagentPanePrompt title={pane.title} />
							</div>
						) : (
							<SubagentUnavailable />
						)}
					</TranscriptProviders>
				</ChatPaneOpeners>
			</ChatMirror>
		</div>
	);
}

/**
 * Answers this subagent's prompts from its pane. The chat composer shows the
 * same prompt, so the Enter shortcut stays with the composer.
 */
function SubagentPanePrompt({ title }: { title: string }) {
	const { permissions, questions } = usePendingInteractions();
	if (permissions.length === 0 && questions.length === 0) return null;
	return (
		<div className="shrink-0 p-3" data-qa-id="subagent-pane-prompt">
			<PendingInteractionPrompt fallback={null} acceptOnEnter={false} ownOrigin={{ title }} />
		</div>
	);
}

function SubagentUnavailable() {
	return (
		<div
			className="text-muted-foreground grid min-h-0 flex-1 place-items-center p-6 text-center"
			data-qa-id="subagent-pane-unavailable"
		>
			<div className="flex max-w-sm flex-col items-center gap-2">
				<CircleAlertIcon className="size-5" />
				<p className="text-foreground text-sm font-medium">Subagent conversation unavailable</p>
				<p className="text-xs">This subagent's chat could not be loaded.</p>
			</div>
		</div>
	);
}

function SubagentTranscript(): ReactNode {
	const availability =
		useOpenCodeExtrasSlice((extras) => transcriptAvailability(extras.state)) ?? "loading";
	const messages = useAuiState((state) => state.thread.messages);
	// A chat that can't be opened never gets a thread of its own to report through.
	const failedToOpen = useAuiState((state) => state.threads.switchError !== undefined);

	if (failedToOpen || availability === "unavailable") return <SubagentUnavailable />;
	if (availability === "loading") {
		return (
			<div
				className="text-muted-foreground grid min-h-0 flex-1 place-items-center text-sm"
				data-qa-id="subagent-pane-loading"
			>
				<div className="flex items-center gap-2">
					<Spinner className="size-4" />
					Loading subagent conversation...
				</div>
			</div>
		);
	}
	if (messages.length === 0) {
		return (
			<div
				className="text-muted-foreground grid min-h-0 flex-1 place-items-center text-sm"
				data-qa-id="subagent-pane-empty"
			>
				<div className="flex items-center gap-2">
					<BotIcon className="size-4" />
					Waiting for subagent activity...
				</div>
			</div>
		);
	}

	return <LiveTranscript messages={messages} />;
}

/**
 * `ReadonlyThreadProvider` hands new messages to its store in an effect, which
 * renders again. When messages arrive faster than that settles, React hits its
 * nested-update limit and throws, so they reach it at a bounded rate.
 */
function LiveTranscript({ messages }: { messages: readonly ThreadMessage[] }) {
	const shown = useThrottledValue(messages, TRANSCRIPT_UPDATE_INTERVAL_MS);
	return (
		<div className="flex min-h-0 flex-1 flex-col" data-qa-id="subagent-pane-transcript">
			<ReadonlyThreadProvider messages={shown}>
				<ReadonlyThread />
			</ReadonlyThreadProvider>
		</div>
	);
}
