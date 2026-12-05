import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { BotIcon, CircleAlertIcon } from "lucide-react";
import { useEffect, type FC } from "react";

import type { DomainObjectState } from "@kilo-desktop/kernel";
import { useDomainObjectState } from "@kilo-desktop/kernel/web";
import { Chats } from "@kilo-desktop/plugin-core/contracts";
import { WorkSessions, type PaneProps } from "@kilo-desktop/plugin-work-sessions/contracts";
import { Spinner } from "@kilo-desktop/ui/components/spinner";

import { subagentPaneChildChatId, subagentPaneParentChatId } from "../../contracts";
import { PendingInteractionPrompt } from "../interactions/kilo-composer-interaction";
import {
	PendingInteractionsScope,
	usePendingInteractions,
} from "../interactions/PendingInteractionsContext";
import { ChatPaneOpeners } from "../panes/chat-pane-openers";
import { ChatConnectionProvider } from "../runtime/chat-connection";
import type { ChatServices } from "../runtime/chat-services";
import { ChatSessionProvider, useRetainedSession } from "../runtime/store/chat-session";
import { useChatStore, useSessionSlice } from "../runtime/store/hooks";
import type { ChatSession, LoadState, Transcript } from "../runtime/store/types";
import { ReadonlyThread } from "../thread/thread";
import { TranscriptProviders } from "../thread/transcript-scope";
import { subagentCallForChild, subagentTranscriptState } from "./subagent-state";

export interface SubagentPaneServices {
	readonly chat: ChatServices;
	readonly queries: QueryClient;
}

export const SubagentIcon: FC<{ className?: string }> = ({ className }) => (
	<BotIcon className={className} />
);

/**
 * The subagent pane: one child chat's transcript (the chat its `object`
 * names), read-only, with the prompt it is waiting on, read from the
 * window's chat store. It also holds the chat that delegated it (named in
 * the pane, else kilo.core's record of the child's parent, else the child's
 * own record, else the work session's first chat for origin's panes), whose
 * `subagent` call tells whether the child belongs to it.
 */
export function createSubagentPane(services: SubagentPaneServices): FC<PaneProps> {
	return (props) => <SubagentPane {...props} services={services} />;
}

function SubagentPane({
	workSessionId,
	pane,
	services,
}: PaneProps & { services: SubagentPaneServices }) {
	const childChatId = subagentPaneChildChatId(pane) ?? undefined;
	return (
		<div className="bg-pane flex h-full min-h-0 flex-col" data-qa-id="kilo-subagent-pane">
			<QueryClientProvider client={services.queries}>
				<ChatConnectionProvider services={services.chat}>
					<ChatSessionProvider sessionId={childChatId}>
						<SubagentPaneBody
							workSessionId={workSessionId}
							pane={pane}
							services={services.chat}
							childChatId={childChatId}
						/>
					</ChatSessionProvider>
				</ChatConnectionProvider>
			</QueryClientProvider>
		</div>
	);
}

function SubagentPaneBody({
	workSessionId,
	pane,
	services,
	childChatId,
}: Pick<PaneProps, "workSessionId" | "pane"> & {
	services: ChatServices;
	childChatId: string | undefined;
}) {
	const store = useChatStore();
	const recordedParent = useDomainObjectState(Chats, (state: DomainObjectState<typeof Chats>) =>
		childChatId ? (state.chats[childChatId]?.parentId ?? null) : null,
	);
	const childsParent = useSessionSlice(childChatId, selectParentId, undefined);
	const firstChat = useDomainObjectState(
		WorkSessions,
		(state: DomainObjectState<typeof WorkSessions>) =>
			state.workSessions.find((candidate) => candidate.id === workSessionId)?.chatIds[0] ?? null,
	);
	const parentChatId =
		subagentPaneParentChatId(pane) ?? recordedParent ?? childsParent ?? firstChat ?? null;
	const workspaceFolders = useDomainObjectState(Chats, (state: DomainObjectState<typeof Chats>) =>
		parentChatId ? state.chats[parentChatId]?.workspaceFolders : undefined,
	);
	const connect = () => services.connectEvents();
	useRetainedSession(store, childChatId, connect);
	useRetainedSession(store, parentChatId, connect);

	return (
		<ChatPaneOpeners workSessionId={workSessionId} chatId={childChatId ?? null}>
			<TranscriptProviders workSessionId={workSessionId} workspaceFolders={workspaceFolders ?? []}>
				<SubagentView childSessionId={childChatId} parentSessionId={parentChatId} />
			</TranscriptProviders>
		</ChatPaneOpeners>
	);
}

const selectParentId = (session: ChatSession) =>
	session.parentSessionId ?? session.info?.parentID ?? undefined;

/**
 * Answers this subagent's prompts from its pane. The chat composer shows the
 * same prompt, so the Enter shortcut stays with the composer.
 */
function SubagentPanePrompt() {
	const { permissions, questions } = usePendingInteractions();
	if (permissions.length === 0 && questions.length === 0) return null;
	return (
		<div className="shrink-0 p-3" data-qa-id="subagent-pane-prompt">
			<PendingInteractionPrompt fallback={null} acceptOnEnter={false} />
		</div>
	);
}

export function SubagentView({
	childSessionId,
	parentSessionId,
}: {
	childSessionId: string | undefined;
	parentSessionId: string | null;
}) {
	if (!childSessionId) return <SubagentUnavailable />;
	return (
		<PendingInteractionsScope sessionId={childSessionId}>
			<div className="flex min-h-0 flex-1 flex-col">
				<SubagentTranscript childSessionId={childSessionId} parentSessionId={parentSessionId} />
				<SubagentPanePrompt />
			</div>
		</PendingInteractionsScope>
	);
}

const IDLE: LoadState = { type: "idle" };
const selectLoadState = (session: ChatSession) => session.status.loadState;
const selectHasMessages = (session: ChatSession) => session.messages.length > 0;

const callPositions = new WeakMap<Transcript, Map<string, number>>();

/** The position of the message whose `subagent` call runs `childSessionId`; -1 without one. */
function delegatingMessageAt(messages: Transcript, childSessionId: string): number {
	let positions = callPositions.get(messages);
	if (!positions) {
		positions = new Map();
		callPositions.set(messages, positions);
	}
	let position = positions.get(childSessionId);
	if (position === undefined) {
		position = messages.findIndex(
			(message) =>
				message.type === "assistant" &&
				subagentCallForChild([message], childSessionId) !== undefined,
		);
		positions.set(childSessionId, position);
	}
	return position;
}

function SubagentTranscript({
	childSessionId,
	parentSessionId,
}: {
	childSessionId: string;
	parentSessionId: string | null;
}) {
	const store = useChatStore();
	const childLoad = useSessionSlice(childSessionId, selectLoadState, IDLE);
	const parentLoad = useSessionSlice(parentSessionId, selectLoadState, IDLE);
	const delegatedAt = useSessionSlice(
		parentSessionId,
		(session) => delegatingMessageAt(session.messages, childSessionId),
		-1,
	);
	// A call in a turn the parent's transcript doesn't show yet (older history
	// read in the background): its turn is shown, as the call's row would be.
	const hiddenCall = useSessionSlice(
		parentSessionId,
		(session) =>
			delegatedAt >= 0 && delegatedAt < session.hiddenCount
				? session.messages[delegatedAt]?.id
				: undefined,
		undefined,
	);
	const hasMessages = useSessionSlice(childSessionId, selectHasMessages, false);
	useEffect(() => {
		if (hiddenCall && parentSessionId) store?.reveal(parentSessionId, hiddenCall);
	}, [hiddenCall, parentSessionId, store]);

	const state = subagentTranscriptState({
		child: childLoad,
		parent: parentSessionId ? parentLoad : undefined,
		delegated: delegatedAt >= 0,
	});

	if (state === "loading") {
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
	if (state === "unavailable") return <SubagentUnavailable />;
	if (!hasMessages) {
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

	return (
		<div className="flex min-h-0 flex-1 flex-col" data-qa-id="subagent-pane-transcript">
			<ReadonlyThread />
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
				<p className="text-xs">The child session could not be restored from this task.</p>
			</div>
		</div>
	);
}
