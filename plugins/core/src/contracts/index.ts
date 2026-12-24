import type { PluginDefinitions } from "@kilo-desktop/kernel";

import { KiloAccount, KiloTerms } from "./account";
import { AgentCatalog } from "./agent-catalog";
import { Chat, ChatConfigPoint, Chats } from "./chats";
import { KiloConfigInspection } from "./config-inspection";
import { ExternalApps } from "./external-apps";
import { Generation } from "./generation";
import { AiProviderPoint, Model, Models } from "./models";
import { KiloServer } from "./server";
import { SessionInfo } from "./session-info";
import { AgentExtension, McpServer, ServerEnv, Tool, ToolApproval } from "./tools";
import { KiloAgentSettings } from "./agent-settings";
import { KiloProjectMemory } from "./project-memory";
import { KiloWorkStyle } from "./work-style";

export * from "./account";
export * from "./agent-catalog";
export * from "./chat-stamp";
export * from "./chats";
export * from "./config-inspection";
export * from "./external-apps";
export * from "./generation";
export * from "./models";
export * from "./server";
export * from "./session-info";
export * from "./tools";
export * from "./agent-settings";
export * from "./project-memory";
export * from "./work-style";

/**
 * kilo.core's public surface: the Kilo server and everything it knows —
 * the account and terms, AI providers and models, chats, one-shot
 * generation, desktop tools and paired external apps — and the extension
 * points through which other plugins add to Kilo. Data only: its UI is drawn
 * by kilo.shell, kilo.work-sessions and kilo.chat. Kilo SDK and wire types never appear here.
 */
export const CORE_PLUGIN_ID = "kilo.core";

export const CORE_DEFINITIONS: PluginDefinitions = {
	extensionPoints: [
		AiProviderPoint,
		McpServer,
		AgentExtension,
		ServerEnv,
		ChatConfigPoint,
		Tool,
		ToolApproval,
	],
	domainObjects: [
		KiloServer,
		KiloConfigInspection,
		KiloAccount,
		KiloTerms,
		Chats,
		SessionInfo,
		AgentCatalog,
		Generation,
		Models,
		ExternalApps,
		KiloWorkStyle,
		KiloAgentSettings,
		KiloProjectMemory,
	],
	entities: [Chat, Model],
};
