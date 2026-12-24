import { z } from "zod";

import { defineDomainObject, method } from "@kilo-desktop/kernel";

/**
 * Agent settings Kilo Desktop changes: agents turned off here (written into
 * the app's own Kilo config, `agent.<name>.disable`, so hidden in every
 * workspace here while the Kilo CLI and VS Code keep them), and the fields of
 * the user's own agents (their files, shared with the CLI and VS Code).
 */
export const KiloAgentSettings = defineDomainObject({
	id: "kilo.core/agent-settings",
	home: "main",
	description: "Agents turned off in Kilo Desktop (the app's Kilo config).",
	state: z.object({
		/** Names of the agents turned off here, sorted. */
		disabled: z.array(z.string()),
	}),
	methods: {
		/**
		 * Changes fields of one of the user's own agents, in its file in their
		 * Kilo config folder (`agent/<name>.md`): front matter keys, or the
		 * instructions (`prompt`, the file's body). `null` removes a key; keys
		 * left out, and any the app doesn't know, stay as they are.
		 */
		updateAgent: method(
			z.object({
				name: z.string().min(1),
				changes: z
					.object({
						description: z.string(),
						prompt: z.string(),
						mode: z.enum(["primary", "subagent", "all"]),
						model: z.string().nullable(),
						variant: z.string().nullable(),
						color: z.string().nullable(),
						steps: z.number().int().positive().nullable(),
						temperature: z.number().min(0).max(2).nullable(),
						hidden: z.boolean().nullable(),
						permission: z.record(z.string(), z.unknown()).nullable(),
					})
					.partial(),
			}),
			z.undefined(),
		),
		/** Turns an agent off or back on in Kilo Desktop; Kilo restarts to pick it up. */
		setDisabled: method(
			z.object({ name: z.string().min(1), disabled: z.boolean() }),
			z.undefined(),
		),
	},
});
