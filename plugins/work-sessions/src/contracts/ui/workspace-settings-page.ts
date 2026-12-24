import type { ComponentType } from "react";
import { z } from "zod";

import { defineExtensionPoint, implementation } from "@kilo-desktop/kernel";

import type { Workspace } from "../model/workspaces";

export interface WorkspaceSettingsPageProps {
	/** The workspace whose settings are open. */
	readonly workspace: Workspace;
}

export interface WorkspaceSettingsPageImplementation {
	readonly component: ComponentType<WorkspaceSettingsPageProps>;
	/** The page's icon in the settings nav. */
	readonly icon: ComponentType<{ className?: string }>;
}

/**
 * A page in workspace settings, listed under its group after the built-in
 * pages. A page naming a built-in placeholder (`fills`) takes its place in
 * the nav (kilo.marketplace's Tools page).
 */
export const WorkspaceSettingsPage = defineExtensionPoint({
	id: "kilo.work-sessions/workspace-settings-page",
	kind: "additive",
	description: "A page in workspace settings.",
	metadata: z.object({
		title: z.string().min(1),
		keywords: z.array(z.string().min(1)).optional(),
		group: z.enum(["workspace", "ai"]),
		/** The built-in placeholder page this page replaces. */
		fills: z.enum(["tools", "agents"]).optional(),
	}),
	implementation: implementation<WorkspaceSettingsPageImplementation>("renderer"),
});
