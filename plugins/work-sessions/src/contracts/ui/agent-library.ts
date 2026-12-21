import type { ComponentType } from "react";
import { z } from "zod";

import { defineExtensionPoint, implementation } from "@kilo-desktop/kernel";

export interface AgentLibraryProps {
	/** The page's title in the breadcrumbs, e.g. "Agents". */
	readonly title?: string;
	/** Shows the default agent every workspace starts with (Global Defaults). */
	readonly showDefaultAgent?: boolean;
}

/**
 * The agent library Global Defaults › Agents shows (kilo.chat's, the same as
 * Settings › Agents): the agents every workspace has. It may drill into an
 * agent; its breadcrumbs go below Agents.
 */
export const AgentLibrary = defineExtensionPoint({
	id: "kilo.work-sessions/agent-library",
	kind: "exclusive",
	description: "The agent library Global Defaults shows.",
	metadata: z.object({}),
	implementation: implementation<ComponentType<AgentLibraryProps>>("renderer"),
});
