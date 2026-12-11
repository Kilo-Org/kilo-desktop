import type { DomainObjectHandle, PluginSdk } from "@kilo-desktop/kernel";
import {
	Chats,
	defineTool,
	Models,
	Tool,
	type ChatSummary,
	type ToolCallContext,
} from "@kilo-desktop/plugin-core/contracts";
import { Panes, WorkSessions } from "@kilo-desktop/plugin-work-sessions/contracts";

import {
	AGENT_PANE_KIND,
	chatPaneObject,
	Drafts,
	LIST_MODELS_TOOL_ID,
	listModelsInput,
	OPEN_AGENT_TOOL_ID,
	openAgentInput,
	START_AGENT_TOOL_ID,
	startAgentInput,
	type ListModelsResult,
	type PeerAgentResult,
	type ResolvedAgentModel,
} from "../../contracts";
import { chatSystemPrompt } from "../../shared/system-prompt";
import { resolveAgentModel, searchAvailableModels } from "./models";

const NO_CALLER_SESSION =
	"Agent tab tools require an originating Kilo chat session; visual focus is never used to pick the session.";
const PANES_UNAVAILABLE = "The session's panes are unavailable.";
const CHATS_UNAVAILABLE = "Chats are unavailable right now.";
const SUBAGENT_CALL_DENIED =
	"Subagents cannot start new peer agent tabs. Return your findings to the parent agent instead.";
const RECURSIVE_SPAWN_DENIED =
	"A peer agent tab started by another agent cannot start further peer agent tabs.";

const LIST_MODELS_DESCRIPTION =
	"Search available connected AI models and their reasoning effort variants in Kilo Desktop. " +
	"Use this before desktop_chat_open_agent or desktop_chat_start_agent when the user asks for a " +
	"specific model, provider, or reasoning effort so you pass an exact available model and variant.";

const OPEN_AGENT_DESCRIPTION =
	"Open a new interactive Agent tab in the calling chat's work session for the user to work in, " +
	"optionally pre-filling its composer with draft text and pre-selecting a requested model, " +
	"reasoning effort, or agent mode for the user to review and send. " +
	"Does not send a message or start an agent turn. Pass model/provider/variant only when the user " +
	"requests a specific model or effort (call desktop_chat_list_models first when unsure). " +
	"Use this only when the user asks to open a separate visible agent tab or tab group — use the " +
	"task tool for internal delegated subtasks.";

const START_AGENT_DESCRIPTION =
	"Create a new peer chat in the calling chat's work session, open its interactive Agent tab " +
	"(in a new side-by-side tab group by default), and immediately send it an initial prompt so it " +
	"starts working in parallel. This is fire-and-forget: the peer agent runs independently and does " +
	"not return its output to you. Pass model/provider/variant only when the user requests a specific " +
	"model or reasoning effort (call desktop_chat_list_models first to pick an exact available model); " +
	"omit them to use the user's default model. Use this only when the user explicitly asks to spin up " +
	"a parallel visible agent tab or hand off independent work — use the task tool for internal delegated subtasks.";

function requireWorkSession(context: ToolCallContext): string {
	if (!context.workSessionId) throw new Error(NO_CALLER_SESSION);
	return context.workSessionId;
}

function toChatModel(resolved: ResolvedAgentModel) {
	return {
		aiProviderId: resolved.aiProviderId,
		modelId: resolved.modelId,
		...(resolved.variant ? { variant: resolved.variant } : {}),
	};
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
 * In-session peer agent tools (`kilo.chat/list_models`, `kilo.chat/open_agent`,
 * and `kilo.chat/start_agent`), scoped strictly to the calling chat's stamped
 * work session (never visual focus):
 *
 * - `list_models` (`readOnly: true`, `approval: "auto"`): searches connected
 *   models and reasoning effort variants in `kilo.core/models`.
 * - `open_agent` (`approval: "auto"`): opens a new `kilo.chat/agent` pane for the
 *   user (in a new side-by-side group by default, or as a tab in the active group).
 *   When `draft` or an explicit `model`/`provider`/`variant`/`agent` is supplied,
 *   the pane id is generated up front and written to `kilo.chat/drafts` BEFORE
 *   `Panes.open` publishes the pane, so `ComposerFocus` and `ComposerSelectionProvider`
 *   restore them on first mount without a race; if `Panes.open` fails, both are cleared.
 * - `start_agent` (`approval: "ask"`): creates a stamped peer chat via
 *   `WorkSessions.createChat` (resolving an explicit model choice or falling back
 *   to the user's preferred model), opens its agent pane, assembles the same system
 *   prompt `AgentPane` uses (`workspaceFolders` + `HTML_RENDER_SYSTEM_PROMPT` +
 *   `Chats.chatConfig`), and sends the initial prompt via `Chats.prompt`. To
 *   prevent runaway agent-spawning chains (including when Auto-approve is on),
 *   subagent callers (`parentId !== null`) and chats already created by
 *   `start_agent` (`spawnedChats`) are refused.
 */
export function activateAgentTools(sdk: PluginSdk): void {
	const spawnedChats = new Set<string>();
	sdk.onDispose(() => spawnedChats.clear());

	sdk.extensions.implement(
		Tool,
		LIST_MODELS_TOOL_ID,
		defineTool({
			description: LIST_MODELS_DESCRIPTION,
			input: listModelsInput,
			run: (input): ListModelsResult =>
				searchAvailableModels(sdk.domainObjects.get(Models)?.getState(), input),
		}),
	);

	sdk.extensions.implement(
		Tool,
		OPEN_AGENT_TOOL_ID,
		defineTool({
			description: OPEN_AGENT_DESCRIPTION,
			input: openAgentInput,
			run: async (input, context): Promise<PeerAgentResult> => {
				const workSessionId = requireWorkSession(context);
				const panes = sdk.domainObjects.get(Panes);
				if (!panes) throw new Error(PANES_UNAVAILABLE);

				const hasModelChoice = Boolean(input.model || input.provider || input.variant);
				const resolvedModel = hasModelChoice
					? resolveAgentModel(sdk.domainObjects.get(Models)?.getState(), {
							model: input.model,
							provider: input.provider,
							variant: input.variant,
							agent: input.agent,
						})
					: undefined;
				const hasSelection = Boolean(input.agent || resolvedModel);

				const placement = input.placement ?? "group";
				const paneId = input.draft || hasSelection ? `pane_${crypto.randomUUID()}` : undefined;
				const drafts = paneId ? sdk.domainObjects.get(Drafts) : null;
				if (paneId && input.draft) {
					await drafts?.methods.setText({ workSessionId, paneId, text: input.draft });
				}
				if (paneId && hasSelection) {
					await drafts?.methods.setSelection({
						workSessionId,
						paneId,
						selection: {
							...(input.agent ? { agent: input.agent } : {}),
							...(resolvedModel ? { model: toChatModel(resolvedModel) } : {}),
						},
					});
				}
				try {
					const pane = await panes.methods.open({
						workSessionId,
						kind: AGENT_PANE_KIND,
						placement,
						...(paneId ? { paneId } : {}),
						...(input.title ? { title: input.title } : {}),
					});
					return {
						workSessionId,
						paneId: pane.id,
						title: pane.title,
						placement,
						...(resolvedModel ? { model: resolvedModel } : {}),
					};
				} catch (error) {
					if (paneId && input.draft) {
						await drafts?.methods
							.setText({ workSessionId, paneId, text: "" })
							.catch(() => undefined);
					}
					if (paneId && hasSelection) {
						await drafts?.methods
							.setSelection({ workSessionId, paneId, selection: null })
							.catch(() => undefined);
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
				const workSessionId = requireWorkSession(context);
				if (!context.chatId) throw new Error(NO_CALLER_SESSION);
				const workSessions = sdk.domainObjects.get(WorkSessions);
				const panes = sdk.domainObjects.get(Panes);
				const chats = sdk.domainObjects.get(Chats);
				if (!workSessions || !panes) throw new Error(PANES_UNAVAILABLE);
				if (!chats) throw new Error(CHATS_UNAVAILABLE);

				const caller = chats.getState().chats[context.chatId];
				if (caller?.parentId) throw new Error(SUBAGENT_CALL_DENIED);
				if (spawnedChats.has(context.chatId)) throw new Error(RECURSIVE_SPAWN_DENIED);

				const resolvedModel = resolveAgentModel(sdk.domainObjects.get(Models)?.getState(), {
					model: input.model,
					provider: input.provider,
					variant: input.variant,
					agent: input.agent,
				});
				const chatModel = resolvedModel ? toChatModel(resolvedModel) : undefined;
				const created = await workSessions.methods.createChat({
					id: workSessionId,
					...(input.agent ? { agent: input.agent } : {}),
					...(chatModel ? { model: chatModel } : {}),
					...(input.title ? { title: input.title } : {}),
				});
				spawnedChats.add(created.id);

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
						...(chatModel ? { model: chatModel } : {}),
					});
					return {
						workSessionId,
						paneId: pane.id,
						chatId: created.id,
						title: pane.title,
						placement,
						...(resolvedModel ? { model: resolvedModel } : {}),
					};
				} catch (error) {
					spawnedChats.delete(created.id);
					if (openedPaneId) {
						await panes.methods
							.close({ workSessionId, paneId: openedPaneId })
							.catch(() => undefined);
					}
					await chats.methods.delete({ id: created.id }).catch(() => undefined);
					throw error;
				}
			},
		}),
	);
}
