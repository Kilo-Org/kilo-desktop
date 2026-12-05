import type { ComponentType } from "react";
import { z } from "zod";

import { defineExtensionPoint, implementation } from "@kilo-desktop/kernel";

/**
 * A section on the Settings → Cleanup page, ordered by priority (highest first).
 * kilo.work-sessions ships its own Sessions section (automatic archiving)
 * through here; kilo.git contributes the Worktrees section.
 */
export const CleanupSection = defineExtensionPoint({
	id: "kilo.work-sessions/cleanup-section",
	kind: "additive",
	description: "A section on the Cleanup settings page.",
	metadata: z.object({
		title: z.string().min(1),
		description: z.string().optional(),
	}),
	implementation: implementation<ComponentType>("renderer"),
});
