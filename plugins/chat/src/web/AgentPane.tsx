import { AssistantRuntimeProvider, useAui, useAuiEvent, useAuiState } from "@assistant-ui/react";
import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import { BotIcon, BotMessageSquareIcon } from "lucide-react";
import {
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
	useSyncExternalStore,
	type FC,
	type ReactNode,
} from "react";

import type { DomainObjectState } from "@kilo-desktop/kernel";
import { useDomainObject, useDomainObjectState } from "@kilo-desktop/kernel/web";
import { Chats, type ModelRef } from "@kilo-desktop/plugin-core/contracts";
import {
	Panes,
	WorkSessions,
	Workspaces,
	type PaneProps,
	type PaneStatus,
	type WorkspacesState,
} from "@kilo-desktop/plugin-work-sessions/contracts";
import { FindScope } from "@kilo-desktop/ui/components/find-bar";
import { ProgressOverlay } from "@kilo-desktop/ui/components/progress-overlay";
import { toast } from "@kilo-desktop/ui/components/sonner";
import { useLatestRef } from "@kilo-desktop/ui/hooks/use-latest-ref";
import { useStableValue } from "@kilo-desktop/ui/hooks/use-stable";

import {
	paneChatId,
	PromptQueues,
	CHAT_TELEMETRY_EVENTS,
	type ComposerContext,
	type PromptPart as MentionPart,
} from "../contracts";
import { ComposerContextContext, useComposerContext } from "./composer/composer-actions";
import { resolveMentionParts, type MentionSource } from "./composer/mention-codec";
import { useWorkFolderOf, WorkFolderProvider } from "./composer/missing-folder";
import { useMentionSources } from "./composer/mention-triggers";
import { focusComposerIn, SESSION_ATTRIBUTE, type ComposerFocus } from "./composer-focus";
import { forkChat, type ForkPhase } from "./fork/fork-chat";
import { ForkProvider, type ForkRequest, type ForkValue } from "./fork/fork-context";
import type { CreatedChat } from "./runtime/chat-backend";
import { ChatConnectionProvider } from "./runtime/chat-connection";
import type { ChatServices } from "./runtime/chat-services";
import {
	PromptPrepareStoppedError,
	type PromptModelRef,
	type PromptPart,
} from "./runtime/prompt-options";
import {
	modelRefToId,
	resolveModelAlias,
	toKiloModelRef,
	toModelRef,
} from "./selection/model-catalog";
import { resolveModelEffort } from "./selection/model-selector";
import { chatSystemPrompt, sessionFolders, type PromptFolder } from "../shared/system-prompt";
import { useChatRuntime } from "./runtime/use-chat-runtime";
import { useChatModelSelection } from "./selection/ChatModelSelectionContext";
import { ComposerSelectionProvider, type PromptSelection } from "./selection/composer-selection";
import {
	isUninstalledSourceModel,
	prepareForPrompt,
	useModelSourcesRef,
} from "./selection/model-source";
import {
	ClientSlashSelectionProvider,
	serverCommandNames,
	useSlashCommands,
} from "./slash-commands/client-slash-commands";
import { bindChatToPane } from "./panes/bind-pane-chat";
import { ChatPaneOpeners } from "./panes/chat-pane-openers";
import { FollowPlanApproval } from "./plan/follow-plan-approval";
import { ChatReadingProvider, type ChatReading } from "./reading/chat-reading";
import { useTracker } from "./shared/telemetry";
import { Thread } from "./thread/thread";
import { TranscriptProviders, useTranscriptAui } from "./thread/transcript-scope";

/** The agent tab's icon: a speech bubble while the agent waits for the person's answer. */
export const AgentIcon: FC<{ className?: string; status?: PaneStatus }> = ({ className, status }) =>
	status === "attention" ? (
		<BotMessageSquareIcon className={className} />
	) : (
		<BotIcon className={className} />
	);

export interface AgentPaneServices {
	readonly chat: ChatServices;
	readonly focus: ComposerFocus;
	/** The window's query cache: Kilo's agent, model and command catalogs. */
	readonly queries: QueryClient;
	/** What this window adds to Reading Mode (Saved, round trips). */
	readonly reading?: ChatReading;
}

interface ChatContext {
	readonly draftTitle: string | undefined;
	readonly workSessionId: string;
	readonly paneId: string;
	readonly workspaceId: string | null;
	readonly directory: string | null;
	readonly folders: readonly PromptFolder[];
	readonly workSessionDirectory: string | null;
	readonly workSessionChatIds: readonly string[];
}

/** Says why a draft's first send failed; the message goes back to the composer. */
function reportStartFailure(error: unknown): void {
	console.error("[kilo.chat] Could not start the chat", error);
	toast.error("Could not start the chat", {
		description:
			error instanceof Error && error.message
				? error.message
				: "Your message was returned to the composer.",
	});
}

/**
 * The agent pane, bound to its window's services: the chat it names (its
 * `object`) or, naming none, a draft whose first send creates a chat in the work session
 * (`WorkSessions.createChat`) and makes it the pane's `object`. A work
 * session can hold several, each its own chat.
 */
export function createAgentPane(services: AgentPaneServices): FC<PaneProps> {
	return (props) => <AgentPane {...props} services={services} />;
}

function AgentPane({
	workSessionId,
	pane,
	workspaceId,
	directory,
	reading,
	services,
}: PaneProps & { services: AgentPaneServices }) {
	const workSession = useDomainObjectState(
		WorkSessions,
		(state: DomainObjectState<typeof WorkSessions>) =>
			state.workSessions.find((candidate) => candidate.id === workSessionId),
	);
	const workspace = useDomainObjectState(Workspaces, (state: WorkspacesState) =>
		state.workspaces.find((candidate) => candidate.id === workspaceId),
	);
	const chats = useDomainObject(Chats);
	const workSessions = useDomainObject(WorkSessions);
	const panes = useDomainObject(Panes);
	const rootRef = useRef<HTMLDivElement>(null);

	const chatId = paneChatId(pane);
	const context: ChatContext = {
		draftTitle: pane.metadata.namedDraft === "true" ? pane.title : undefined,
		workSessionId,
		paneId: pane.id,
		workspaceId,
		directory,
		folders: sessionFolders(
			(workspace?.folders ?? []).map(({ path, isPrimary }) => ({ path, isPrimary })),
			directory,
		),
		workSessionDirectory: workSession?.directory ?? null,
		workSessionChatIds: workSession?.chatIds ?? [],
	};
	const latest = useLatestRef(context);
	const { mounted, thread } = useMountedChat(chatId);
	// Keyed on the folders' content, not the array, so a re-published
	// workspace with the same folders keeps the composer context.
	const workspaceFolders = useStableValue(context.folders, sameFolders);

	const createChat = async (): Promise<CreatedChat> => {
		if (!workSessions) throw new Error("Kilo chats aren't available.");
		const current = latest.current;
		thread.startCreating();
		let chat;
		try {
			chat = await workSessions.methods.createChat({
				id: current.workSessionId,
				...(current.draftTitle ? { title: current.draftTitle } : {}),
			});
		} catch (error) {
			thread.stopCreating();
			throw error;
		}
		const renamedTitle = latest.current.draftTitle;
		if (renamedTitle && renamedTitle !== current.draftTitle) {
			try {
				await chats?.methods.rename({ id: chat.id, title: renamedTitle });
			} catch (error) {
				console.error("[kilo.chat] Could not apply the draft name to its chat", error);
				toast.error("Could not save the chat name", {
					description:
						error instanceof Error && error.message
							? error.message
							: "The chat kept its default name.",
				});
			}
		}
		thread.created(chat.id);
		services.focus.announceDraftChatCreated({
			workSessionId: current.workSessionId,
			chatId: chat.id,
			fromNewSession: false,
		});
		// kilo.work-sessions lists the chat in the work session on its own
		// (it is stamped with it), so retry transient pane-update failures here
		// rather than losing the pane's pointer silently across restarts.
		await bindChatToPane(panes, current.workSessionId, current.paneId, chat.id);
		return { id: chat.id, directory: chat.directory };
	};

	const directoryOf = (id: string) => {
		const known = chats?.getState().chats[id]?.directory;
		if (known) return known;
		const current = latest.current;
		return current.workSessionChatIds.includes(id) ? current.workSessionDirectory : null;
	};

	const getSystem = async (id: string) => {
		const current = latest.current;
		const folders = chats?.getState().chats[id]?.workspaceFolders ?? current.folders;
		const config = await chats?.methods
			.chatConfig({
				chatId: id,
				workSessionId: current.workSessionId,
				workspaceId: current.workspaceId,
				directory: current.directory,
			})
			.catch(() => undefined);
		return chatSystemPrompt(folders, config?.instructions ?? []);
	};

	const track = useTracker();
	const [forkPhase, setForkPhase] = useState<ForkPhase | null>(null);
	// Guards a double click, which lands before the phase re-renders.
	const forking = useRef(false);
	const fork = ({ chatId: source, messageId, midTurn }: ForkRequest) => {
		if (forking.current) return;
		forking.current = true;
		void forkChat({
			workSessions,
			panes,
			workSessionId: latest.current.workSessionId,
			chatId: source,
			messageId,
			onPhase: setForkPhase,
			track: (success) => track(CHAT_TELEMETRY_EVENTS.chatForked, { success, midTurn }),
		}).finally(() => {
			forking.current = false;
		});
	};
	const forkValue: ForkValue = { fork, pending: forkPhase !== null };

	const composer: ComposerContext = {
		workSessionId,
		chatId: mounted.chatId,
		directory,
		workspaceId,
		workspaceFolders,
	};

	return (
		<div
			ref={rootRef}
			className="relative flex h-full min-h-0 flex-col"
			data-qa-id="kilo-agent-pane"
			{...{ [SESSION_ATTRIBUTE]: workSessionId }}
		>
			<FindScope
				data-qa-id="kilo-agent-pane-content"
				inert={forkPhase !== null}
				aria-busy={forkPhase !== null}
				className="flex min-h-0 flex-1 flex-col"
				searchRootSelector='[data-slot="aui_message-group"]'
				qaPrefix="chat-find"
				placeholder="Find in transcript"
			>
				<QueryClientProvider client={services.queries}>
					<ChatConnectionProvider services={services.chat}>
						<ChatThread
							key={mounted.generation}
							chatId={mounted.chatId}
							services={services.chat}
							focus={services.focus}
							paneId={pane.id}
							composer={composer}
							createChat={createChat}
							directoryOf={directoryOf}
							getSystem={getSystem}
							onChatId={(id) => {
								if (id) thread.show(id);
							}}
							focusRoot={() => focusComposerIn(rootRef.current)}
						>
							<ForkProvider value={forkValue}>
								<ChatReadingProvider
									reading={services.reading}
									pane={reading}
									workSessionId={workSessionId}
									paneId={pane.id}
									chatId={chatId}
								>
									<Thread />
								</ChatReadingProvider>
							</ForkProvider>
						</ChatThread>
					</ChatConnectionProvider>
				</QueryClientProvider>
			</FindScope>
			{forkPhase ? (
				<ProgressOverlay
					message={forkPhase === "forking" ? "Forking the chat…" : "Opening the chat…"}
					data-qa-id="kilo-fork-progress"
				/>
			) : null}
		</div>
	);
}

type WorkspaceFolder = ComposerContext["workspaceFolders"][number];

function sameFolders(previous: readonly WorkspaceFolder[], next: readonly WorkspaceFolder[]) {
	return (
		previous.length === next.length &&
		previous.every(
			(folder, index) =>
				folder.path === next[index]!.path && folder.isPrimary === next[index]!.isPrimary,
		)
	);
}

interface ThreadReport {
	/** A draft's first send is creating its chat. */
	readonly creating: boolean;
	/** The chat the thread last said it shows. */
	readonly chatId: string | null;
	/** How many times it has said so; tells a report from one made before a remount. */
	readonly reports: number;
}

/**
 * What the pane's thread says about itself, written by its callbacks (the
 * runtime's thread id, a draft's first send) and read during the pane's
 * render through `useSyncExternalStore`, so a render always sees the latest
 * report even when it arrives between renders. A draft's chat is reported
 * created and no longer creating in one change, so no render sees the
 * second without the first.
 */
class ThreadReports {
	#report: ThreadReport = { creating: false, chatId: null, reports: 0 };
	readonly #listeners = new Set<() => void>();

	readonly subscribe = (listener: () => void) => {
		this.#listeners.add(listener);
		return () => {
			this.#listeners.delete(listener);
		};
	};

	readonly getSnapshot = () => this.#report;

	startCreating() {
		this.#set({ ...this.#report, creating: true });
	}

	stopCreating() {
		this.#set({ ...this.#report, creating: false });
	}

	created(chatId: string) {
		this.#set({ creating: false, chatId, reports: this.#report.reports + 1 });
	}

	show(chatId: string) {
		this.#set({ ...this.#report, chatId, reports: this.#report.reports + 1 });
	}

	#set(report: ThreadReport) {
		this.#report = report;
		for (const listener of this.#listeners) listener();
	}
}

/**
 * The chat the pane's thread is mounted for, and the generation that keys it.
 * A new `chatId` remounts the thread unless the thread itself already shows
 * it (reported by the runtime or a draft's first send since the last
 * remount) or a draft is creating its chat: the work session may list the
 * new chat before the pane records it, and neither may remount the thread
 * that is sending the first message.
 */
function useMountedChat(chatId: string | null) {
	const [thread] = useState(() => new ThreadReports());
	const report = useSyncExternalStore(thread.subscribe, thread.getSnapshot);
	const [mounted, setMounted] = useState({ generation: 0, chatId, reports: report.reports });
	// A remount shows its chat until the thread reports another.
	const shownChatId = report.reports === mounted.reports ? mounted.chatId : report.chatId;
	if (!report.creating && chatId !== mounted.chatId && chatId !== shownChatId) {
		setMounted({ generation: mounted.generation + 1, chatId, reports: report.reports });
	}
	return { mounted, thread };
}

export interface ChatThreadProps {
	readonly chatId: string | null;
	readonly services: ChatServices;
	readonly focus: ComposerFocus;
	readonly paneId: string;
	readonly composer: ComposerContext;
	readonly createChat: () => Promise<CreatedChat>;
	readonly directoryOf: (chatId: string) => string | null;
	readonly getSystem: (chatId: string) => Promise<string | undefined>;
	readonly onChatId: (chatId: string | undefined) => void;
	readonly onPrompted?: (chatId: string) => void;
	readonly onPromptFailed?: (chatId: string) => void;
	readonly onQueuedFromDraft?: (chatId: string) => void;
	/**
	 * The thread's unmount is final (the New Session page): a first message it
	 * hadn't sent yet goes to main's prompt queue, or else to the work
	 * session's draft. Not for a pane a hidden Activity keeps sending.
	 */
	readonly handOverFirstPrompt?: boolean;
	readonly onPromoteDraftRef?: { current: ((chatId: string) => void) | null };
	readonly focusRoot: () => void;
	/** What shows the thread: the transcript and composer, or the New Session page's composer. */
	readonly children: ReactNode;
}

/**
 * A chat's runtime and the providers its transcript and composer read, around
 * `children`. Keeps its unsent draft with the window's composer domain, and
 * registers the pane for focus/insert while it belongs to a work session.
 */
async function prepareThreadModel({
	model,
	prepareOptions,
	sources,
	focus,
	selectionListeners,
}: {
	readonly model: PromptModelRef;
	readonly prepareOptions: { readonly signal?: AbortSignal } | undefined;
	readonly sources: ReturnType<typeof useModelSourcesRef>["current"];
	readonly focus: ComposerFocus;
	readonly selectionListeners: Set<(next: PromptSelection) => void>;
}): Promise<{ switchedTo?: PromptModelRef; resolvedModel?: PromptModelRef } | undefined> {
	const hasSource = sources.some(
		(candidate) =>
			candidate.metadata.aiProviderId === model.providerID &&
			Boolean(candidate.implementation?.prepare),
	);
	if (!hasSource) return undefined;
	const doneWaiting = focus.beginWaitingOnModel(toModelRef(model));
	const innerAbort = new AbortController();
	const onOuterAbort = () =>
		innerAbort.abort(prepareOptions?.signal?.reason ?? new PromptPrepareStoppedError());
	if (prepareOptions?.signal) {
		if (prepareOptions.signal.aborted) onOuterAbort();
		else prepareOptions.signal.addEventListener("abort", onOuterAbort, { once: true });
	}
	let switchedTo: PromptModelRef | undefined;
	let resolveSwitched = (_outcome: { switchedTo: PromptModelRef }) => {};
	const switchedPromise = new Promise<{ switchedTo: PromptModelRef }>((resolve) => {
		resolveSwitched = resolve;
	});
	const onSelectionChanged = (next: PromptSelection) => {
		if (
			next.model &&
			(next.model.providerID !== model.providerID || next.model.modelID !== model.modelID)
		) {
			switchedTo = next.model;
			innerAbort.abort();
			resolveSwitched({ switchedTo: next.model });
		}
	};
	selectionListeners.add(onSelectionChanged);
	try {
		const preparePromise = prepareForPrompt(model, sources, {
			signal: innerAbort.signal,
		});
		preparePromise.catch(() => undefined);
		const raceResult = await Promise.race([preparePromise, switchedPromise]);
		if (switchedTo) return { switchedTo };
		if (raceResult && "resolvedModel" in raceResult && raceResult.resolvedModel) {
			return { resolvedModel: raceResult.resolvedModel };
		}
		return undefined;
	} catch (error) {
		if (switchedTo) return { switchedTo };
		throw error;
	} finally {
		prepareOptions?.signal?.removeEventListener("abort", onOuterAbort);
		selectionListeners.delete(onSelectionChanged);
		doneWaiting();
	}
}

export function ChatThread({
	composer,
	focus,
	paneId,
	focusRoot,
	handOverFirstPrompt,
	onPromoteDraftRef,
	children,
	...options
}: ChatThreadProps) {
	const selection = useRef<PromptSelection>({});
	const selectionListeners = useRef(new Set<(next: PromptSelection) => void>());
	const commandNames = useRef<readonly string[]>([]);
	const sources = useLatestRef<readonly MentionSource[]>(useMentionSources());
	const latestComposer = useLatestRef(composer);
	const modelSources = useModelSourcesRef();
	const workFolder = useWorkFolderOf(composer.workSessionId);
	const latestWorkFolder = useLatestRef(workFolder);
	const runtime = useChatRuntime({
		...options,
		prepareFolder: () => latestWorkFolder.current.prepare(),
		onCreateFailed: reportStartFailure,
		getAgent: () => selection.current.agent,
		getModel: () => selection.current.model,
		getVariant: () => selection.current.variant,
		getKnownCommandNames: () => commandNames.current,
		holdForModel: () =>
			selection.current.isUninstalledModel && selection.current.model
				? toModelRef(selection.current.model)
				: null,
		prepareModel: (model, prepareOptions) =>
			prepareThreadModel({
				model,
				prepareOptions,
				sources: modelSources.current,
				focus,
				selectionListeners: selectionListeners.current,
			}),
		resolveParts: (parts: readonly PromptPart[]) => {
			const { chatId: _chatId, ...context } = latestComposer.current;
			// Only text parts are rewritten; the rest pass through as they came.
			return resolveMentionParts(parts as readonly MentionPart[], sources.current, context);
		},
		...(handOverFirstPrompt
			? {
					firstPromptHandover: {
						keepDraft: (workSessionId: string, text: string) => focus.setDraft(workSessionId, text),
					},
				}
			: {}),
	});
	const aui = useTranscriptAui();
	const getSelection = () => selection.current;
	return (
		<AssistantRuntimeProvider aui={aui} runtime={runtime}>
			<ComposerContextProvider composer={composer}>
				<ComposerSelectionProvider
					draft={options.chatId === null}
					focus={focus}
					paneId={paneId}
					onPromoteDraftRef={onPromoteDraftRef}
					onSelection={(next) => {
						selection.current = next;
						for (const listener of [...selectionListeners.current]) listener(next);
					}}
				>
					<ClientSlashSelectionProvider getSelection={getSelection}>
						<CommandNames
							directory={composer.directory}
							onNames={(names) => {
								commandNames.current = names;
							}}
						/>
						<ComposerRegistration
							focus={focus}
							workSessionId={composer.workSessionId}
							paneId={paneId}
							chatId={options.chatId}
							focusRoot={focusRoot}
						/>
						<ModelHoldWatcher focus={focus} chatId={options.chatId} sourcesRef={modelSources} />
						<FollowPlanApproval />
						<ThreadPaneOpeners>
							<TranscriptProviders
								workSessionId={composer.workSessionId}
								workspaceFolders={composer.workspaceFolders}
							>
								<WorkFolderProvider value={workFolder}>{children}</WorkFolderProvider>
							</TranscriptProviders>
						</ThreadPaneOpeners>
					</ClientSlashSelectionProvider>
				</ComposerSelectionProvider>
			</ComposerContextProvider>
		</AssistantRuntimeProvider>
	);
}

/** The composer's context, with the chat the thread shows once a draft has created it. */
function ComposerContextProvider({
	composer,
	children,
}: {
	composer: ComposerContext;
	children: ReactNode;
}) {
	const remoteId = useAuiState((state) => state.threadListItem.remoteId) ?? null;
	const value =
		remoteId && remoteId !== composer.chatId ? { ...composer, chatId: remoteId } : composer;
	return (
		<ComposerContextContext.Provider value={value}>{children}</ComposerContextContext.Provider>
	);
}

/** Pane openers for the chat the thread shows, once a draft has created it too. */
function ThreadPaneOpeners({ children }: { children: ReactNode }) {
	const { workSessionId, chatId } = useComposerContext();
	return (
		<ChatPaneOpeners workSessionId={workSessionId} chatId={chatId}>
			{children}
		</ChatPaneOpeners>
	);
}

/**
 * Reports the names of Kilo's slash commands for the chat's folder, for
 * prompts to read later: the server's only, as the `/` menu lists them
 * (without those a client command hides), so a client command is never sent.
 */
function CommandNames({
	directory,
	onNames,
}: {
	directory: string | null;
	onNames: (names: readonly string[]) => void;
}) {
	const { commands } = useSlashCommands(directory);
	const commandNames = serverCommandNames(commands);
	// The parent stores the names in a ref read at send time, so reporting them re-renders nothing.
	// react-doctor-disable-next-line react-doctor/no-prop-callback-in-effect
	useLayoutEffect(() => onNames(commandNames), [onNames, commandNames]);
	return null;
}

/**
 * Registers the composer with the window's composer domain and keeps its
 * draft (for a work session pane, or for the New Session page when
 * `workSessionId` is null), once the runtime shows the pane's chat: a chat's
 * thread loads after a placeholder thread whose composer is thrown away (and
 * emptied) when it does.
 */
function ComposerRegistration({
	chatId,
	...props
}: {
	focus: ComposerFocus;
	workSessionId: string | null;
	paneId: string;
	/** The chat the pane opened, or null for a draft. */
	chatId: string | null;
	focusRoot: () => void;
}) {
	const showsChat = useAuiState(
		(state) => chatId === null || state.threadListItem.remoteId === chatId,
	);
	return showsChat ? <ShownComposerRegistration {...props} /> : null;
}

async function watchHeldModelPreparation({
	chatId,
	heldForModel,
	sourcesRef,
	focus,
	promptQueues,
	signal,
	onResolvedModel,
	getVariant,
}: {
	readonly chatId: string;
	readonly heldForModel: ModelRef;
	readonly sourcesRef: ReturnType<typeof useModelSourcesRef>;
	readonly focus: ComposerFocus;
	readonly promptQueues: NonNullable<ReturnType<typeof useDomainObject<typeof PromptQueues>>>;
	readonly signal: AbortSignal;
	readonly onResolvedModel: (resolved: ModelRef) => void;
	readonly getVariant: (resolved: ModelRef) => string | undefined;
}): Promise<void> {
	const doneWaiting = focus.beginWaitingOnModel(heldForModel);
	try {
		const outcome = await prepareForPrompt(
			{ providerID: heldForModel.aiProviderId, modelID: heldForModel.modelId },
			sourcesRef.current,
			{ signal },
		);
		if (signal.aborted) return;
		const resolved = outcome?.resolvedModel ? toModelRef(outcome.resolvedModel) : heldForModel;
		onResolvedModel(resolved);
		const variant = getVariant(resolved);
		await promptQueues.methods.releaseModelHold({
			chatId,
			model: resolved,
			...(variant ? { variant } : {}),
		});
	} catch {
		if (signal.aborted) return;
		await promptQueues.methods.pauseModelHold({ chatId }).catch(() => undefined);
	} finally {
		doneWaiting();
	}
}

async function releaseHoldToSwitchedModel({
	chatId,
	targetModel,
	variant,
	sourcesRef,
	promptQueues,
	signal,
}: {
	readonly chatId: string;
	readonly targetModel: PromptModelRef;
	readonly variant: string | undefined;
	readonly sourcesRef: ReturnType<typeof useModelSourcesRef>;
	readonly promptQueues: NonNullable<ReturnType<typeof useDomainObject<typeof PromptQueues>>>;
	readonly signal: AbortSignal;
}): Promise<void> {
	try {
		const outcome = await prepareForPrompt(targetModel, sourcesRef.current, { signal });
		if (signal.aborted) return;
		const resolved = outcome?.resolvedModel
			? toModelRef(outcome.resolvedModel)
			: toModelRef(targetModel);
		await promptQueues.methods.releaseModelHold({
			chatId,
			model: resolved,
			...(variant ? { variant } : {}),
		});
	} catch {
		// If switching to another local model fails preparation, leave the queue paused.
		if (!signal.aborted) {
			await promptQueues.methods.pauseModelHold({ chatId }).catch(() => undefined);
		}
	}
}

/**
 * Watches a chat's `heldForModel` prompt queue: prepares the downloading model
 * and releases the queue as soon as the model is truly loaded (pausing if the
 * download is canceled), or immediately releases the queue onto a newly chosen
 * ready model when the user switches models in the picker.
 */
function ModelHoldWatcher({
	focus,
	chatId: initialChatId,
	sourcesRef,
}: {
	focus: ComposerFocus;
	chatId: string | null;
	sourcesRef: ReturnType<typeof useModelSourcesRef>;
}) {
	const remoteId = useAuiState((state) => state.threadListItem.remoteId) ?? null;
	const chatId = remoteId ?? initialChatId;
	const promptQueues = useDomainObject(PromptQueues);
	const heldKey = useDomainObjectState(PromptQueues, (state) => {
		const held = chatId ? state.queues[chatId]?.heldForModel : undefined;
		return held ? `${held.aiProviderId}\u0000${held.modelId}` : null;
	});
	const queuePaused =
		useDomainObjectState(PromptQueues, (state) =>
			chatId ? (state.queues[chatId]?.paused ?? false) : false,
		) ?? false;
	const { model, setModel, effort, catalog, modelSource } = useChatModelSelection();
	const selectedUninstalled = isUninstalledSourceModel(modelSource, model);
	const latestSelection = useLatestRef({ model, setModel, effort, catalog });

	const heldSep = heldKey?.indexOf("\u0000") ?? -1;
	// The held model once downloaded: the same pick, not a switch to another model.
	const heldInstalled =
		typeof heldKey === "string" && heldSep > 0
			? resolveModelAlias(catalog, {
					providerID: heldKey.slice(0, heldSep),
					modelID: heldKey.slice(heldSep + 1),
				})
			: undefined;
	const switchedReadyModel =
		heldKey !== null &&
		model !== undefined &&
		!selectedUninstalled &&
		`${model.providerID}\u0000${model.modelID}` !== heldKey &&
		!(
			heldInstalled &&
			heldInstalled.providerID === model.providerID &&
			heldInstalled.modelID === model.modelID
		)
			? model
			: undefined;

	useEffect(() => {
		if (!chatId || !promptQueues || !switchedReadyModel) return;
		const controller = new AbortController();
		const activeEffort = resolveModelEffort(
			latestSelection.current.catalog?.models ?? [],
			modelRefToId(switchedReadyModel),
			latestSelection.current.effort,
		);
		void releaseHoldToSwitchedModel({
			chatId,
			targetModel: switchedReadyModel,
			variant: activeEffort,
			sourcesRef,
			promptQueues,
			signal: controller.signal,
		});
		return () => {
			controller.abort();
		};
	}, [chatId, latestSelection, promptQueues, sourcesRef, switchedReadyModel]);

	useEffect(() => {
		if (!chatId || !promptQueues || !heldKey || queuePaused || switchedReadyModel) return;
		const sep = heldKey.indexOf("\u0000");
		if (sep <= 0) return;
		const heldForModel: ModelRef = {
			aiProviderId: heldKey.slice(0, sep),
			modelId: heldKey.slice(sep + 1),
		};
		const controller = new AbortController();
		void watchHeldModelPreparation({
			chatId,
			heldForModel,
			sourcesRef,
			focus,
			promptQueues,
			signal: controller.signal,
			onResolvedModel: (resolved) => {
				const current = latestSelection.current.model;
				if (
					current &&
					current.providerID === heldForModel.aiProviderId &&
					current.modelID === heldForModel.modelId &&
					(resolved.aiProviderId !== heldForModel.aiProviderId ||
						resolved.modelId !== heldForModel.modelId)
				) {
					latestSelection.current.setModel(toKiloModelRef(resolved));
				}
			},
			getVariant: (resolved) =>
				resolveModelEffort(
					latestSelection.current.catalog?.models ?? [],
					modelRefToId(toKiloModelRef(resolved)),
					latestSelection.current.effort,
				),
		});
		return () => {
			controller.abort();
		};
	}, [
		chatId,
		focus,
		heldKey,
		latestSelection,
		promptQueues,
		queuePaused,
		sourcesRef,
		switchedReadyModel,
	]);

	return null;
}

function ShownComposerRegistration({
	focus,
	workSessionId,
	paneId,
	focusRoot,
}: {
	focus: ComposerFocus;
	workSessionId: string | null;
	paneId: string;
	focusRoot: () => void;
}) {
	const aui = useAui();
	const text = useAuiState((state) => state.composer.text);
	// Registering prefills an empty composer with the pane's draft, so it
	// must happen once per mount: a re-run while a send has just emptied the
	// composer (before its draft is cleared) would put the sent text back.
	const latestFocusRoot = useLatestRef(focusRoot);
	useEffect(
		() =>
			focus.register({
				workSessionId,
				paneId,
				focus: () => latestFocusRoot.current(),
				getText: () => aui.composer.getState().text,
				setText: (next) => aui.composer.setText(next),
			}),
		[aui, focus, paneId, workSessionId, latestFocusRoot],
	);
	useEffect(
		() => focus.reportDraft(workSessionId, paneId, text),
		[focus, paneId, workSessionId, text],
	);
	useAuiEvent("composer.send", () => focus.clearDraft(workSessionId, paneId));
	return null;
}
