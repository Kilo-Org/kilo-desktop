import { QueryClient } from "@tanstack/react-query";
import { CoffeeIcon } from "lucide-react";

import { definePlugin, KernelCommand, type DomainObjectAccess } from "@kilo-desktop/kernel";
import { Chats, KiloServer } from "@kilo-desktop/plugin-core/contracts";
import {
	PaneKind,
	Panes,
	WorkSessionAction,
	WorkSessionStarter,
} from "@kilo-desktop/plugin-work-sessions/contracts";

import { SettingsSection } from "@kilo-desktop/plugin-shell/contracts";
import {
	ChatWindow,
	ComposerAction,
	MessageAction,
	OPEN_WORK_SESSION_RENDERER_ID,
	SelectionAction,
	paneChatId,
	PermissionRenderer,
	START_AGENT_PERMISSION_RENDERER_ID,
	ToolRenderer,
} from "../contracts";
import { AgentIcon, createAgentPane } from "./AgentPane";
import { createCompactCommand } from "./compaction/compact-command";
import { BUILTIN_COMPOSER_ACTIONS } from "./composer/builtin-actions";
import { BUILTIN_MESSAGE_ACTIONS } from "./thread/builtin-message-actions";
import { BUILTIN_SELECTION_ACTIONS } from "./saved/builtin-selection-actions";
import { activateComposerFocus, ComposerFocus } from "./composer-focus";
import { openWorkSessionPermissionRenderer } from "./interactions/open-work-session-permission";
import { startAgentPermissionRenderer } from "./interactions/peer-agent-permission";
import { implementPermissionAutoAnswer } from "./interactions/visible-permissions";
import { createToggleKeepAwake, KeepAwakeSettings } from "./keep-awake/keep-awake";
import { handOverLegacyChoices } from "./legacy-hand-over";
import { MediaIcon, MediaPane } from "./media/MediaPane";
import { createAgentPaneTitleSource } from "./panes/agent-pane-title";
import { AgentsMenu } from "./panes/AgentsMenu";
import { createPlanPane, PlanIcon } from "./plan/PlanPane";
import { activateChatReading } from "./reading/chat-reading";
import { activateChatSaved } from "./saved/chat-saved";
import { ChatServices } from "./runtime/chat-services";
import { createChatSessionStarter } from "./starter/ChatSessionStarter";
import { createSubagentPane, SubagentIcon } from "./subagents/SubagentPane";
import { BUILTIN_TOOL_RENDERERS } from "./tools/builtin-renderers";

/** Commands the composer handles itself, while focused; registered so their shortcuts are listed. */
const LOCALLY_HANDLED_COMMANDS = ["send-message", "new-line", "cycle-agent"] as const;

/**
 * kilo.chat in a window: the agent, plan, subagent and media pane kinds, the
 * New Session page's composer (`kilo.work-sessions/work-session-starter`), the
 * window's composer domain object, its own composer actions and transcript
 * renderers, the composer's commands (`compact`, placed in the `/` menu by its
 * manifest), and which permission requests Auto approve answers
 * (`kilo.work-sessions/permission-auto-answer`), and what its
 * panes offer Reading Mode. One `ChatServices` (the live
 * connection to the Kilo server and its event stream) and one query cache are
 * shared by every pane in the window.
 */
export const chatWebEntry = definePlugin({
	register(sdk) {
		let chat!: ChatServices;
		let queries!: QueryClient;
		let windowDomainObjects: DomainObjectAccess | undefined;
		sdk.domainObjects.provide(ChatWindow, (ctx) => {
			windowDomainObjects = ctx.domainObjects;
			chat = new ChatServices(() => ctx.domainObjects.get(KiloServer));
			queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
			ctx.onDispose(() => {
				chat.dispose();
				queries.clear();
			});
			return { initialState: {}, methods: {} };
		});
		const focus = new ComposerFocus();
		activateComposerFocus(sdk, focus);
		const reading = activateChatReading(sdk, windowDomainObjects);
		reading.saved = activateChatSaved(sdk, reading);

		sdk.extensions.implement(PaneKind, "agent", {
			component: createAgentPane({ chat, focus, queries, reading }),
			icon: AgentIcon,
			title: createAgentPaneTitleSource(sdk),
			rename: {
				label: "Rename chat",
				async save(workSessionId, pane, title) {
					const id = paneChatId(pane);
					if (id) {
						const chats = sdk.domainObjects.get(Chats);
						if (!chats) throw new Error("Kilo chats aren't available.");
						await chats.methods.rename({ id, title });
						return;
					}
					const panes = sdk.domainObjects.get(Panes);
					if (!panes) throw new Error("Panes aren't available.");
					await panes.methods.update({
						workSessionId,
						paneId: pane.id,
						title,
						metadata: { ...pane.metadata, namedDraft: "true" },
					});
				},
			},
			// Loads the chat the pane would show, so opening the work session shows it at once.
			prefetch: ({ workSession, pane }) => {
				const chatId = paneChatId(pane);
				if (!chatId) return;
				const directory =
					sdk.domainObjects.get(Chats)?.getState().chats[chatId]?.directory ??
					workSession.directory;
				chat.prefetchHistory(chatId, directory);
			},
		});
		sdk.extensions.implement(PaneKind, "plan", {
			component: createPlanPane({ chat, queries, reading }),
			icon: PlanIcon,
		});
		sdk.extensions.implement(PaneKind, "subagent", {
			component: createSubagentPane({ chat, queries }),
			icon: SubagentIcon,
		});
		sdk.extensions.implement(PaneKind, "media", { component: MediaPane, icon: MediaIcon });
		sdk.extensions.implement(WorkSessionAction, "agents", AgentsMenu);
		sdk.extensions.implement(SettingsSection, "keep-awake", {
			component: KeepAwakeSettings,
			icon: CoffeeIcon,
		});
		sdk.extensions.implement(KernelCommand, "toggle-keep-awake", createToggleKeepAwake(sdk));
		sdk.extensions.implement(
			WorkSessionStarter,
			"composer",
			createChatSessionStarter({ chat, focus, queries }),
		);

		for (const [id, implementation] of Object.entries(BUILTIN_COMPOSER_ACTIONS)) {
			sdk.extensions.implement(ComposerAction, id, implementation);
		}
		for (const [id, implementation] of Object.entries(BUILTIN_MESSAGE_ACTIONS)) {
			sdk.extensions.implement(MessageAction, id, implementation);
		}
		for (const [id, implementation] of Object.entries(BUILTIN_SELECTION_ACTIONS)) {
			sdk.extensions.implement(SelectionAction, id, implementation);
		}
		sdk.extensions.implement(KernelCommand, "compact", createCompactCommand(chat));
		for (const [id, implementation] of Object.entries(BUILTIN_TOOL_RENDERERS)) {
			sdk.extensions.implement(ToolRenderer, id, implementation);
		}
		sdk.extensions.implement(
			PermissionRenderer,
			START_AGENT_PERMISSION_RENDERER_ID,
			startAgentPermissionRenderer,
		);
		sdk.extensions.implement(
			PermissionRenderer,
			OPEN_WORK_SESSION_RENDERER_ID,
			openWorkSessionPermissionRenderer,
		);
		for (const id of LOCALLY_HANDLED_COMMANDS) {
			sdk.extensions.implement(KernelCommand, id, () => undefined);
		}
		implementPermissionAutoAnswer(sdk);
		handOverLegacyChoices(sdk);
	},
});
