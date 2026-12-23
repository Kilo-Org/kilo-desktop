import type { DomainObjectHandle, PluginSdk } from "@kilo-desktop/kernel";
import {
	Chats,
	defineTool,
	Models,
	Tool,
	type ChatSummary,
	type ToolCallContext,
} from "@kilo-desktop/plugin-core/contracts";
import {
	isAgentStartedChat,
	Panes,
	WorkSessions,
} from "@kilo-desktop/plugin-work-sessions/contracts";

import {
	AGENT_PANE_KIND,
	chatPaneObject,
	Drafts,
	OPEN_AGENT_TOOL_ID,
	openAgentInput,
	START_AGENT_TOOL_ID,
	startAgentInput,
	type PeerAgentResult,
} from "../../contracts";
import { resolveAgentModel } from "../../shared/agent-models";
import { chatSystemPrompt } from "../../shared/system-prompt";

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

async function buildSystemPrompt(
	chats: DomainObjectHandle<typeof Chats>,
	workSessionId: string,
	created: ChatSummary,
): Promise<string> {
	const config = await chats.methods
		.chatConfig({
			chatId: created.id,
			workSessionId,
			workspaceId: created.workspaceId,
			directory: created.directory,
		})
		.catch(() => undefined);
	return chatSystemPrompt(created.workspaceFolders, config?.instructions ?? []);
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
 * - `open_agent` (`approval: "auto"`): opens a new `kilo.chat/agent` pane for the
 *   user (in a new side-by-side group by default, or as a tab in the active group),
 *   capped at `MAX_OPEN_AGENT_PANES_PER_CALLER` open panes per caller. When
 *   `draft` is supplied, the pane ID is generated up front and written to
 *   `kilo.chat/drafts` BEFORE `Panes.open` publishes the pane, so `ComposerFocus`
 *   restores the draft on first mount without a race; any failure rolls back the
 *   draft and releases the reserved slot.
 * - `start_agent` (`approval: "ask"`): capped at `MAX_PEER_AGENTS_PER_CALLER`
 *   active peer chats per caller, resolves informal model/provider/effort
 *   requests, creates a stamped peer chat via `WorkSessions.createChat`, opens
 *   its agent pane, assembles the same system prompt `AgentPane` uses, and sends
 *   the initial prompt via `Chats.prompt`. `activate` also shows the work session
 *   when it isn't the caller's. On failure, closes the pane and
 *   deletes the chat, releasing the spawn guard and slot only after
 *   `Chats.delete` succeeds.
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
				const paneId = input.draft ? `pane_${crypto.randomUUID()}` : undefined;
				const drafts = paneId ? sdk.domainObjects.get(Drafts) : null;
				try {
					if (paneId && input.draft) {
						await drafts?.methods.setText({ workSessionId, paneId, text: input.draft });
					}
					const pane = await panes.methods.open({
						workSessionId,
						kind: AGENT_PANE_KIND,
						placement,
						...(paneId ? { paneId } : {}),
						...(input.title ? { title: input.title } : {}),
					});
					openedPanesByCaller.commit(callerId, reservation, pane.id);
					return { workSessionId, paneId: pane.id, title: pane.title, placement };
				} catch (error) {
					openedPanesByCaller.release(callerId, reservation);
					if (paneId && input.draft) {
						await drafts?.methods.setText({ workSessionId, paneId, text: "" }).catch((cleanup) => {
							sdk.logger.warn("failed to clear pre-filled draft after open_agent error", {
								workSessionId,
								paneId,
								error: cleanup instanceof Error ? cleanup.message : String(cleanup),
							});
						});
					}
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

				const resolvedModel = resolveAgentModel(sdk.domainObjects.get(Models)?.getState(), {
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
				let created: ChatSummary;
				try {
					created = await workSessions.methods.createChat({
						id: workSessionId,
						startedByChatId: callerId,
						...(input.agent ? { agent: input.agent } : {}),
						...(modelRef ? { model: modelRef } : {}),
						...(input.title ? { title: input.title } : {}),
					});
				} catch (error) {
					spawnedByCaller.release(callerId, reservation);
					throw error;
				}
				spawnedChats.add(created.id);
				spawnedByCaller.commit(callerId, reservation, created.id);

				const placement = input.placement ?? "group";
				const activate = input.activate ?? false;
				let openedPaneId: string | undefined;
				try {
					const pane = await panes.methods.open({
						workSessionId,
						kind: AGENT_PANE_KIND,
						object: chatPaneObject(created.id),
						placement,
						activate,
						...(input.title ? { title: input.title } : {}),
					});
					openedPaneId = pane.id;
					const system = await buildSystemPrompt(chats, workSessionId, created);
					await chats.methods.prompt({
						chatId: created.id,
						parts: [{ type: "text", text: input.prompt }],
						system,
						...(input.agent ? { agent: input.agent } : {}),
						...(modelRef ? { model: modelRef } : {}),
					});
					if (activate && workSessionId !== caller.workSessionId) {
						await showWorkSession(workSessions, workSessionId);
					}
					return {
						workSessionId,
						paneId: pane.id,
						chatId: created.id,
						title: pane.title,
						...(resolvedModel ? { model: resolvedModel } : {}),
						placement,
					};
				} catch (error) {
					if (openedPaneId) {
						await panes.methods.close({ workSessionId, paneId: openedPaneId }).catch((cleanup) => {
							sdk.logger.warn("failed to close agent pane after start_agent error", {
								workSessionId,
								paneId: openedPaneId,
								error: cleanup instanceof Error ? cleanup.message : String(cleanup),
							});
						});
					}
					await chats.methods
						.delete({ id: created.id })
						.then(() => {
							spawnedChats.delete(created.id);
							spawnedByCaller.release(callerId, created.id);
						})
						.catch((cleanup) => {
							sdk.logger.warn("failed to delete peer chat after start_agent error", {
								workSessionId,
								chatId: created.id,
								error: cleanup instanceof Error ? cleanup.message : String(cleanup),
							});
						});
					throw error;
				}
			},
		}),
	);
}
