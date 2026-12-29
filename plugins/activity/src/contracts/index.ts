import { z } from "zod";
import { defineDomainObject, method, type PluginDefinitions } from "@kilo-desktop/kernel";
import {
	discoveryOutcome,
	discoverySuggestion,
	discoverySource,
} from "@kilo-desktop/plugin-core/contracts";

export const ACTIVITY_VIEW = "kilo.activity/activity";
export type Source = z.infer<typeof discoverySource>;
const sourceInput = z.object({ source: discoverySource });
const sourceState = sourceInput.extend({
	status: z.enum(["disconnected", "authorizing", "checking", "complete", "failed", "reconnect"]),
	label: z.string().optional(),
	scopes: z.array(z.string()),
	message: z.string().optional(),
	lastSuccess: z.number().optional(),
	accountId: z.string().optional(),
});
export type SourceState = z.infer<typeof sourceState>;
const card = discoverySuggestion.extend({
	id: z.string(),
	updatedAt: z.number(),
	/** The person picked `workspaceId`, so later checks keep it. */
	workspaceChosen: z.boolean().optional(),
});
export type Card = z.infer<typeof card>;
const run = z.object({
	id: z.string(),
	agentId: z.string(),
	startedAt: z.number(),
	finishedAt: z.number().optional(),
	sources: z.array(discoverySource),
	outcomes: z.array(discoveryOutcome),
});
export type Run = z.infer<typeof run>;
const state = z.object({
	signedIn: z.boolean(),
	sources: z.array(sourceState),
	cards: z.array(card),
	runs: z.array(run),
	/** Checks while the app is running. Queues saved before this existed have them off. */
	background: z
		.object({ enabled: z.boolean(), nextCheckAt: z.number().optional() })
		.default({ enabled: false }),
});
export type ActivityState = z.infer<typeof state>;
export const Tasks = defineDomainObject({
	id: "kilo.activity/tasks",
	home: "main",
	description: "Saved work suggestions, approved sources and recent discovery runs.",
	state,
	lookup: ({ cards }, id) => cards.find((card) => card.id === id),
	methods: {
		connect: method(sourceInput, z.undefined()),
		disconnect: method(sourceInput, z.undefined()),
		refresh: method(z.object({}), z.undefined()),
		cancel: method(z.object({}), z.undefined()),
		setBackgroundChecks: method(z.object({ enabled: z.boolean() }), z.undefined()),
		/** Where the task's session starts; null for no workspace. */
		setWorkspace: method(
			z.object({ id: z.string(), workspaceId: z.string().nullable() }),
			z.undefined(),
		),
		clear: method(z.object({}), z.undefined()),
	},
});
export const ACTIVITY_DEFINITIONS: PluginDefinitions = { domainObjects: [Tasks] };
