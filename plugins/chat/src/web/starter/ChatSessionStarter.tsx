import { QueryClientProvider } from "@tanstack/react-query";
import { useEffect, useRef, type FC } from "react";

import type { DomainObjectState } from "@kilo-desktop/kernel";
import { useDomainObject, useDomainObjectState } from "@kilo-desktop/kernel/web";
import { Chats } from "@kilo-desktop/plugin-core/contracts";
import {
	Panes,
	WorkSessions,
	Workspaces,
	type StartedWorkSession,
	type WorkSessionStarterProps,
} from "@kilo-desktop/plugin-work-sessions/contracts";
import { useLatestRef } from "@kilo-desktop/ui/hooks/use-latest-ref";
import { cn } from "@kilo-desktop/ui/lib/utils";

import {
	AGENT_PANE_KIND,
	PromptQueues,
	chatPaneObject,
	type ComposerContext,
} from "../../contracts";
import { ChatThread, reportStartFailure, type AgentPaneServices } from "../AgentPane";
import { Composer } from "../composer/composer";
import { ComposerActionSlotView } from "../composer/composer-actions";
import { focusComposerIn } from "../composer-focus";
import type { CreatedChat } from "../runtime/chat-backend";
import { ChatConnectionProvider } from "../runtime/chat-connection";
import type { UnsentMessage } from "../runtime/first-prompt-handover";
import { prepareQueuedPrompt, type QueuePromptOptions } from "../runtime/queued-prompt";
import { chatSystemPrompt, sessionFolders } from "../runtime/system-prompt";
import type { PromptSelection } from "../selection/composer-selection";
import { clearPendingStart, setPendingStart } from "./pending-start";

import "../thread/composer.css";

/** Chat text size in place of the UI one, as in the thread. */
const CHAT_TYPOGRAPHY_CLASS =
	"[--app-ui-text-size:var(--app-chat-text-size)] [--leading-relaxed:1.5]";

/**
 * Origin's draft composer on the New Session page, with the `draft-footer`
 * composer actions in a strip tucked under it while any of them shows
 * something (kilo.work-sessions draws where the work session runs above the
 * starter).
 */
function StarterComposer() {
	return (
		<div
			data-qa-id="kilo-session-starter"
			className={cn(
				"aui-root @container chat-starter-flat flex w-full flex-col [--composer-bg:var(--composer-draft,var(--color-card))]",
				CHAT_TYPOGRAPHY_CLASS,
			)}
			style={{
				["--composer-radius" as string]: "1rem",
				["--composer-padding" as string]: "8px",
			}}
		>
			<div className="relative z-10">
				<Composer isDraft />
			</div>
			<div
				data-qa-id="kilo-composer-draft-footer"
				className="border-border-subtle bg-foreground/[0.06] dark:bg-muted relative z-0 -mt-(--composer-radius) flex w-full items-center justify-between gap-2 rounded-b-(--composer-radius) border border-t-0 px-1 pt-5 pb-1 has-[>[data-slot=composer-draft-actions]:empty]:hidden"
			>
				<div data-slot="composer-draft-actions" className="flex min-w-0 flex-1 items-center gap-1">
					<ComposerActionSlotView slot="draft-footer" />
				</div>
			</div>
		</div>
	);
}

const selectWorkspaces = (state: DomainObjectState<typeof Workspaces>) => state.workspaces;

function workspaceFolders(
	workspaces: DomainObjectState<typeof Workspaces>["workspaces"] | undefined,
	workspaceId: string | null,
): ComposerContext["workspaceFolders"] {
	return (workspaces?.find((workspace) => workspace.id === workspaceId)?.folders ?? []).map(
		({ path, isPrimary }) => ({ path, isPrimary }),
	);
}

/**
 * kilo.chat's work session starter (`kilo.work-sessions/work-session-starter`):
 * a chat with no work session yet. Its first send starts the work session
 * where the New Session page says.
 * - For a ready work session (local or existing copy): creates the chat and an
 *   Agent pane showing it, then opens the work session once the server has the
 *   message (or refused it). Discards the work session if chat creation fails.
 * - For a preparing work session (new worktree created asynchronously in main):
 *   opens a draft Agent pane and switches to the work session at once, showing
 *   the sent message optimistically while git creates the worktree; once the
 *   chat is ready, handover enqueues the message in main and attaches the chat
 *   to the pane.
 */
export function createChatSessionStarter(services: AgentPaneServices): FC<WorkSessionStarterProps> {
	return (props) => <ChatSessionStarter {...props} services={services} />;
}

function ChatSessionStarter({
	workspaceId,
	directory,
	start,
	focusRequest,
	services,
}: WorkSessionStarterProps & { services: AgentPaneServices }) {
	const chats = useDomainObject(Chats);
	const workSessions = useDomainObject(WorkSessions);
	const panes = useDomainObject(Panes);
	const queue = useDomainObject(PromptQueues);
	const workspaces = useDomainObjectState(Workspaces, selectWorkspaces);
	const rootRef = useRef<HTMLDivElement>(null);
	const latestStart = useLatestRef(start);
	const started = useRef<StartedWorkSession | null>(null);
	const outgoing = useRef<{
		message: UnsentMessage;
		prompt: QueuePromptOptions;
		selection: PromptSelection;
	} | null>(null);
	const preparingPane = useRef<{ workSessionId: string; paneId: string } | null>(null);
	const handedOff = useRef(false);

	useEffect(() => {
		if (!focusRequest) return;
		// After the editor has mounted, when the page was just shown.
		const frame = requestAnimationFrame(() => focusComposerIn(rootRef.current));
		return () => cancelAnimationFrame(frame);
	}, [focusRequest]);
	const folders = workspaceFolders(workspaces, workspaceId);

	const attachPreparedPane = async (workSessionId: string, chatId: string) => {
		const target = preparingPane.current;
		if (!target || target.workSessionId !== workSessionId) return;
		preparingPane.current = null;
		await panes?.methods
			.update({
				workSessionId: target.workSessionId,
				paneId: target.paneId,
				object: chatPaneObject(chatId),
			})
			.catch(() => undefined);
	};

	const createChat = async (): Promise<CreatedChat> => {
		if (!workSessions || !chats) throw new Error("Kilo chats aren't available.");
		const workSession = await latestStart.current();
		const pending = outgoing.current;
		const seedSelection = (chatId: string) => {
			if (pending?.selection) services.chat.selections.seed(chatId, pending.selection);
		};
		if (workSession.preparing) {
			const pane = await panes?.methods.open({
				workSessionId: workSession.workSessionId,
				kind: AGENT_PANE_KIND,
			});
			if (pane) {
				preparingPane.current = { workSessionId: workSession.workSessionId, paneId: pane.id };
			}
			if (pending) {
				setPendingStart(workSession.workSessionId, {
					message: pending.message,
					selection: pending.selection,
					retry: async () => {
						await workSessions.methods.retrySetup({ id: workSession.workSessionId });
						const chat = await workSessions.methods.createChat({ id: workSession.workSessionId });
						seedSelection(chat.id);
						if (queue) {
							const prompt = await prepareQueuedPrompt(
								{
									content: pending.message.text
										? [{ type: "text", text: pending.message.text }]
										: [],
									attachments: pending.message.attachments,
								},
								chat.id,
								pending.prompt,
							);
							await queue.methods.enqueue({ chatId: chat.id, id: crypto.randomUUID(), prompt });
						}
						await attachPreparedPane(workSession.workSessionId, chat.id);
					},
				});
			}
			handedOff.current = true;
			await workSession.open();
			// Waits for main's background copy creation and creates the chat in it.
			try {
				const chat = await workSessions.methods.createChat({ id: workSession.workSessionId });
				seedSelection(chat.id);
				return { id: chat.id, directory: chat.directory, workSessionId: workSession.workSessionId };
			} catch (error) {
				const current = workSessions
					.getState()
					.workSessions.find((session) => session.id === workSession.workSessionId);
				if (current?.setup?.status !== "failed") {
					clearPendingStart(workSession.workSessionId);
					reportStartFailure(error);
				}
				throw error;
			}
		}
		try {
			const chat = await workSessions.methods.createChat({ id: workSession.workSessionId });
			seedSelection(chat.id);
			await panes?.methods.open({
				workSessionId: workSession.workSessionId,
				kind: AGENT_PANE_KIND,
				object: chatPaneObject(chat.id),
			});
			if (pending) {
				setPendingStart(
					workSession.workSessionId,
					{
						message: pending.message,
						selection: pending.selection,
						retry: async () => undefined,
					},
					{ ttlMs: 10_000 },
				);
			}
			started.current = workSession;
			return { id: chat.id, directory: chat.directory, workSessionId: workSession.workSessionId };
		} catch (error) {
			clearPendingStart(workSession.workSessionId);
			await workSession.discard().catch(() => undefined);
			throw error;
		}
	};

	/** Opens the work session once its first message is sent, or failed: its chat then shows why. */
	const openStarted = (chatId: string) => {
		const prepared = preparingPane.current;
		if (prepared) {
			void attachPreparedPane(prepared.workSessionId, chatId);
			return;
		}
		const workSession = started.current;
		started.current = null;
		void workSession?.open();
	};

	const directoryOf = (id: string) => chats?.getState().chats[id]?.directory ?? null;

	const getSystem = async (id: string) => {
		const chat = chats?.getState().chats[id];
		const config = await chats?.methods
			.chatConfig({
				chatId: id,
				workSessionId: chat?.workSessionId ?? started.current?.workSessionId ?? null,
				workspaceId: chat?.workspaceId ?? workspaceId,
				directory: chat?.directory ?? directory,
			})
			.catch(() => undefined);
		const chatFolders = chat?.workspaceFolders.length ? chat.workspaceFolders : folders;
		return chatSystemPrompt(
			sessionFolders(chatFolders, chat?.directory ?? directory),
			config?.instructions ?? [],
		);
	};

	const composer: ComposerContext = {
		workSessionId: null,
		chatId: null,
		directory,
		workspaceId,
		workspaceFolders: folders,
	};

	return (
		<div ref={rootRef} className="w-full">
			<QueryClientProvider client={services.queries}>
				<ChatConnectionProvider services={services.chat}>
					<ChatThread
						chatId={null}
						services={services.chat}
						focus={services.focus}
						paneId="new-session"
						composer={composer}
						createChat={createChat}
						directoryOf={directoryOf}
						getSystem={getSystem}
						onChatId={() => undefined}
						onPrompted={openStarted}
						onPromptFailed={openStarted}
						onCreateFailed={(error) => {
							if (!handedOff.current) reportStartFailure(error);
						}}
						handOverFirstPrompt
						onSending={(message, prompt) => {
							outgoing.current = {
								message,
								prompt,
								selection: {
									agent: prompt.getAgent?.(),
									model: prompt.getModel?.(),
									variant: prompt.getVariant?.(),
								},
							};
						}}
						onHandedOver={async (chat, outcome) => {
							if (!chat.workSessionId) return;
							await attachPreparedPane(chat.workSessionId, chat.id);
							if (!outcome.ok) clearPendingStart(chat.workSessionId);
						}}
						focusRoot={() => focusComposerIn(rootRef.current)}
					>
						<StarterComposer />
					</ChatThread>
				</ChatConnectionProvider>
			</QueryClientProvider>
		</div>
	);
}
