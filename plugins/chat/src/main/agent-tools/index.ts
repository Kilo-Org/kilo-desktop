import type { DomainObjectHandle, PluginSdk } from "@kilo-desktop/kernel";
import {
	Chats,
	defineTool,
	ModelPreferences,
	Models,
	Tool,
	type ToolCallContext,
} from "@kilo-desktop/plugin-core/contracts";
import {
	isAgentStartedChat,
	Panes,
	WorkSessions,
} from "@kilo-desktop/plugin-work-sessions/contracts";

import {
	ChatPanes,
	OPEN_AGENT_TOOL_ID,
	openAgentInput,
	START_AGENT_TOOL_ID,
	startAgentInput,
	type PeerAgentResult,
} from "../../contracts";
import { modelChoices, resolveAgentModel } from "../../shared/agent-models";
import { leftoverChatId } from "../chat-panes/start-agent";

export const MAX_PEER_AGENTS_PER_CALLER = 5;
export const MAX_OPEN_AGENT_PANES_PER_CALLER = 5;

const NO_CALLER_SESSION =
	"Agent tab tools require an originating Kilo chat session; visual focus is never used to pick the session.";
const UNKNOWN_CALLER_SESSION =
	"The originating Kilo chat session is not yet available to open or start peer agent tabs.";
const PANES_UNAVAILABLE = "The session's panes are unavailable.";
const CHATS_UNAVAILABLE = "Chats are unavailable right now.";
const SUBAGENT_CALL_DENIED =
	"Subagents cannot open or start peer agent tabs. Return your findings to the parent agent instead.";
const RECURSIVE_SPAWN_DENIED =
	"A peer agent tab started by another agent cannot open or start further peer agent tabs.";
const NOT_CREATED_BY_CALLER =
	"This chat didn't create that session. Start agents in this session, or in one that desktop_work_sessions_open_work_session returned to you.";
const SESSION_ARCHIVED = "That session is archived. Open a new one instead.";
const FAN_OUT_LIMIT_EXCEEDED = `A chat can start at most ${MAX_PEER_AGENTS_PER_CALLER} active peer agent tabs.`;
const OPEN_LIMIT_EXCEEDED = `A chat can open at most ${MAX_OPEN_AGENT_PANES_PER_CALLER} active agent tabs.`;

const OPEN_AGENT_DESCRIPTION =
	"Open a new interactive Agent tab in the calling chat's work session for the user to work in, " +
	"optionally pre-filling its composer with draft text for the user to review and send. " +
	"Does not send a message or start an agent turn. Use this only when the user asks to open a " +
	"separate visible agent tab or tab group — use the task tool for internal delegated subtasks.";

const START_AGENT_DESCRIPTION =
	"Create a new peer chat in the calling chat's work session, or in one you opened with " +
	"desktop_work_sessions_open_work_session (pass its workSessionId), open its interactive Agent tab " +
	"(in a new side-by-side tab group by default), and immediately send it an initial prompt so it " +
	"starts working in parallel. Accepts informal model names (for example, 'opus', 'claude sonnet', " +
	"'gpt 5'), provider names, and reasoning effort variants when the user asks for a specific model. " +
	"This is fire-and-forget: the peer agent runs independently and does not return its output to you. " +
	"Use this only when the user explicitly asks to spin up a parallel visible agent tab or hand off " +
	"independent work — use the task tool for internal delegated subtasks.";

/**
 * Synchronously reserves and commits per-caller capacity slots so parallel tool
 * calls from the same caller cannot race past the cap or overwrite each other's
 * tracking sets.
 */
class CallerSlotTracker {
	readonly #slotsByCaller = new Map<string, Set<string>>();
	readonly #inFlight = new Set<string>();

	clear(): void {
		this.#slotsByCaller.clear();
		this.#inFlight.clear();
	}

	prune(isLive: (slotId: string) => boolean, isCallerLive: (callerId: string) => boolean): void {
		for (const [callerId, slots] of this.#slotsByCaller) {
			let hasInFlight = false;
			for (const slotId of slots) {
				if (this.#inFlight.has(slotId)) {
					hasInFlight = true;
				} else if (!isLive(slotId)) {
					slots.delete(slotId);
				}
			}
			if (slots.size === 0 || (!hasInFlight && !isCallerLive(callerId))) {
				this.#slotsByCaller.delete(callerId);
			}
		}
	}

	reserve(callerId: string, max: number, errorMessage: string): string {
		let slots = this.#slotsByCaller.get(callerId);
		if (!slots) {
			slots = new Set<string>();
			this.#slotsByCaller.set(callerId, slots);
		}
		if (slots.size >= max) {
			throw new Error(errorMessage);
		}
		const token = `pending_${crypto.randomUUID()}`;
		slots.add(token);
		this.#inFlight.add(token);
		return token;
	}

	commit(callerId: string, token: string, realId: string): void {
		this.#inFlight.delete(token);
		const slots = this.#slotsByCaller.get(callerId);
		if (!slots) return;
		slots.delete(token);
		slots.add(realId);
	}

	release(callerId: string, slotId: string): void {
		this.#inFlight.delete(slotId);
		const slots = this.#slotsByCaller.get(callerId);
		if (!slots) return;
		slots.delete(slotId);
		if (slots.size === 0) this.#slotsByCaller.delete(callerId);
	}
}

/** Where `start_agent` starts: the caller's own work session, or one the caller created. */
function targetWorkSession(
	workSessions: DomainObjectHandle<typeof WorkSessions>,
	caller: { readonly workSessionId: string; readonly chatId: string },
	requested: string | undefined,
): string {
	if (!requested || requested === caller.workSessionId) return caller.workSessionId;
	const target = workSessions.getState().workSessions.find(({ id }) => id === requested);
	if (target?.createdByChatId !== caller.chatId) throw new Error(NOT_CREATED_BY_CALLER);
	if (target.archived) throw new Error(SESSION_ARCHIVED);
	return target.id;
}

/**
 * Peer agent tools (`kilo.chat/open_agent` and `kilo.chat/start_agent`), scoped
 * to the calling chat's stamped work session (never visual focus) and, for
 * `start_agent`, the work sessions that chat created (`createdByChatId`):
 *
 * - Both tools fail closed when the caller chat is missing from `Chats` state, is
 *   a subagent (`parentId !== null`), or was itself started by `start_agent`
 *   (`spawnedChats`, and across restarts the work session's
 *   `agentStartedChats`). Both enforce per-caller active limits via synchronous slot
 *   reservation (`CallerSlotTracker`) so concurrent tool calls cannot race past
 *   the cap.
 * - `open_agent` (`approval: "auto"`) is `ChatPanes.openAgent`, capped at
 *   `MAX_OPEN_AGENT_PANES_PER_CALLER` open panes per caller.
 * - `start_agent` (`approval: "ask"`) is `ChatPanes.startAgent`, capped at
 *   `MAX_PEER_AGENTS_PER_CALLER` active peer chats per caller. It resolves
 *   informal model/provider/effort requests, leaves the caller's pane active by
 *   default, and with `activate` also shows the work session when it isn't the
 *   caller's. A failed start frees its slot, unless its chat couldn't be
 *   deleted: that one keeps the slot and the spawn guard.
 */
export function activateAgentTools(sdk: PluginSdk): void {
	const spawnedChats = new Set<string>();
	const spawnedByCaller = new CallerSlotTracker();
	const openedPanesByCaller = new CallerSlotTracker();
	sdk.onDispose(() => {
		spawnedChats.clear();
		spawnedByCaller.clear();
		openedPanesByCaller.clear();
	});

	const pruneDeleted = (
		chats: DomainObjectHandle<typeof Chats>,
		panes?: DomainObjectHandle<typeof Panes> | null,
	): void => {
		const state = chats.getState();
		if (state.ready) {
			for (const id of spawnedChats) {
				if (!state.chats[id]) spawnedChats.delete(id);
			}
			spawnedByCaller.prune(
				(childId) => Boolean(state.chats[childId]),
				(callerId) => Boolean(state.chats[callerId]),
			);
		}
		if (panes) {
			const livePaneIds = new Set<string>();
			for (const session of Object.values(panes.getState().byWorkSession)) {
				for (const pane of session.panes) livePaneIds.add(pane.id);
			}
			openedPanesByCaller.prune(
				(paneId) => livePaneIds.has(paneId),
				(callerId) => !state.ready || Boolean(state.chats[callerId]),
			);
		}
	};

	const requireChatPanes = () => {
		const chatPanes = sdk.domainObjects.get(ChatPanes);
		if (!chatPanes) throw new Error(PANES_UNAVAILABLE);
		return chatPanes.methods;
	};

	/** Best effort: the agent is already working, so a failure here must not undo it. */
	const showWorkSession = (
		workSessions: DomainObjectHandle<typeof WorkSessions>,
		workSessionId: string,
	): Promise<void> =>
		workSessions.methods.requestOpen({ id: workSessionId }).catch((error: unknown) => {
			sdk.logger.warn("failed to show the session an agent was started in", {
				workSessionId,
				error: error instanceof Error ? error.message : String(error),
			});
		});

	const assertRootCaller = (
		context: ToolCallContext,
		chats: DomainObjectHandle<typeof Chats>,
		panes?: DomainObjectHandle<typeof Panes> | null,
	): { workSessionId: string; chatId: string } => {
		if (!context.workSessionId || !context.chatId) throw new Error(NO_CALLER_SESSION);
		pruneDeleted(chats, panes);
		const caller = chats.getState().chats[context.chatId];
		if (!caller) throw new Error(UNKNOWN_CALLER_SESSION);
		if (caller.parentId !== null) throw new Error(SUBAGENT_CALL_DENIED);
		const workSessions = sdk.domainObjects.get(WorkSessions)?.getState().workSessions ?? [];
		if (spawnedChats.has(context.chatId) || isAgentStartedChat(workSessions, context.chatId)) {
			throw new Error(RECURSIVE_SPAWN_DENIED);
		}
		return { workSessionId: context.workSessionId, chatId: context.chatId };
	};

	sdk.extensions.implement(
		Tool,
		OPEN_AGENT_TOOL_ID,
		defineTool({
			description: OPEN_AGENT_DESCRIPTION,
			input: openAgentInput,
			run: async (input, context): Promise<PeerAgentResult> => {
				const chats = sdk.domainObjects.get(Chats);
				if (!chats) throw new Error(CHATS_UNAVAILABLE);
				const panes = sdk.domainObjects.get(Panes);
				const { workSessionId, chatId: callerId } = assertRootCaller(context, chats, panes);
				if (!panes) throw new Error(PANES_UNAVAILABLE);

				const reservation = openedPanesByCaller.reserve(
					callerId,
					MAX_OPEN_AGENT_PANES_PER_CALLER,
					OPEN_LIMIT_EXCEEDED,
				);
				const placement = input.placement ?? "group";
				try {
					const { paneId, title } = await requireChatPanes().openAgent({
						workSessionId,
						placement,
						title: input.title,
						draft: input.draft,
					});
					openedPanesByCaller.commit(callerId, reservation, paneId);
					return { workSessionId, paneId, title, placement };
				} catch (error) {
					openedPanesByCaller.release(callerId, reservation);
					throw error;
				}
			},
		}),
	);

	sdk.extensions.implement(
		Tool,
		START_AGENT_TOOL_ID,
		defineTool({
			description: START_AGENT_DESCRIPTION,
			input: startAgentInput,
			run: async (input, context): Promise<PeerAgentResult> => {
				const chats = sdk.domainObjects.get(Chats);
				if (!chats) throw new Error(CHATS_UNAVAILABLE);
				const panes = sdk.domainObjects.get(Panes);
				const caller = assertRootCaller(context, chats, panes);
				const callerId = caller.chatId;
				const workSessions = sdk.domainObjects.get(WorkSessions);
				if (!workSessions || !panes) throw new Error(PANES_UNAVAILABLE);
				const workSessionId = targetWorkSession(workSessions, caller, input.workSessionId);

				const choices = modelChoices(
					sdk.domainObjects.get(Models)?.getState(),
					sdk.domainObjects.get(ModelPreferences)?.getState(),
				);
				const resolvedModel = resolveAgentModel(choices, {
					model: input.model,
					provider: input.provider,
					variant: input.variant,
					agent: input.agent,
				});
				const modelRef = resolvedModel
					? {
							aiProviderId: resolvedModel.aiProviderId,
							modelId: resolvedModel.modelId,
							...(resolvedModel.variant ? { variant: resolvedModel.variant } : {}),
						}
					: undefined;

				const reservation = spawnedByCaller.reserve(
					callerId,
					MAX_PEER_AGENTS_PER_CALLER,
					FAN_OUT_LIMIT_EXCEEDED,
				);
				const placement = input.placement ?? "group";
				const activate = input.activate ?? false;
				const keepSlot = (chatId: string) => {
					spawnedChats.add(chatId);
					spawnedByCaller.commit(callerId, reservation, chatId);
				};
				try {
					const { chatId, paneId, title } = await requireChatPanes().startAgent({
						workSessionId,
						prompt: input.prompt,
						title: input.title,
						agent: input.agent,
						model: modelRef,
						placement,
						activate,
						startedByChatId: callerId,
					});
					keepSlot(chatId);
					if (activate && workSessionId !== caller.workSessionId) {
						await showWorkSession(workSessions, workSessionId);
					}
					return {
						workSessionId,
						paneId,
						chatId,
						title,
						...(resolvedModel ? { model: resolvedModel } : {}),
						placement,
					};
				} catch (error) {
					const leftover = leftoverChatId(error);
					if (leftover) keepSlot(leftover);
					else spawnedByCaller.release(callerId, reservation);
					throw error;
				}
			},
		}),
	);
}
