import { z } from "zod";

import { defineDomainObject, method } from "@kilo-desktop/kernel";

const enabledRevision = z.int().nonnegative();

export const KeepAwake = defineDomainObject({
	id: "kilo.chat/keep-awake",
	home: "main",
	description: "The user's app-wide opt-in to prevent idle system sleep while chats have work.",
	state: z.object({
		available: z.boolean(),
		enabled: z.boolean(),
		enabledRevision,
		active: z.boolean(),
		confirmed: z.boolean(),
		error: z.string().optional(),
	}),
	methods: {
		setEnabled: method(
			z.object({
				enabled: z.boolean(),
				confirmed: z.boolean().optional(),
				expectedRevision: enabledRevision.optional(),
			}),
			z.undefined(),
		),
	},
});
