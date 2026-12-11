import { z } from "zod";

/**
 * In-session peer agent tools (`list_models`, `open_agent`, and `start_agent`),
 * allowing an agent to inspect available models and open another
 * `kilo.chat/agent` pane (or tab group) inside the calling chat's work session.
 *
 * - `list_models` (`readOnly: true`, `approval: "auto"`): searches connected
 *   models and reasoning variants from `kilo.core/models`.
 * - `open_agent` (`approval: "auto"`): opens a blank or draft-prefilled agent
 *   pane for the user (optionally pre-selecting a model/variant/agent) — never
 *   starts an autonomous LLM turn.
 * - `start_agent` (`approval: "ask"`): creates a peer chat in the calling work
 *   session, opens its agent pane, and dispatches an initial prompt.
 */

export const LIST_MODELS_TOOL_ID = "list_models";
export const LIST_MODELS_TOOL_NAME = "desktop_chat_list_models";

export const OPEN_AGENT_TOOL_ID = "open_agent";
export const OPEN_AGENT_TOOL_NAME = "desktop_chat_open_agent";

export const START_AGENT_TOOL_ID = "start_agent";
export const START_AGENT_TOOL_NAME = "desktop_chat_start_agent";

export const PEER_AGENT_TOOL_RENDERER_ID = "peer-agent";
export const START_AGENT_PERMISSION_RENDERER_ID = "start-agent";

export const AGENT_TITLE_MAX_LENGTH = 200;
export const AGENT_PROMPT_MAX_LENGTH = 50_000;
export const AGENT_MODE_MAX_LENGTH = 100;
export const AGENT_MODEL_MAX_LENGTH = 200;
export const AGENT_PROVIDER_MAX_LENGTH = 100;
export const AGENT_VARIANT_MAX_LENGTH = 100;
export const LIST_MODELS_DEFAULT_LIMIT = 20;
export const LIST_MODELS_MAX_LIMIT = 50;

export const peerAgentPlacementSchema = z.enum(["group", "tab"]);
export type PeerAgentPlacement = z.output<typeof peerAgentPlacementSchema>;

const modelChoiceFields = {
	model: z
		.string()
		.trim()
		.min(1)
		.max(AGENT_MODEL_MAX_LENGTH)
		.optional()
		.describe(
			"Optional model name, model ID, or <provider>/<model> requested by the user. Omit to keep the user's default model; call desktop_chat_list_models first to inspect exact IDs and variants.",
		),
	provider: z
		.string()
		.trim()
		.min(1)
		.max(AGENT_PROVIDER_MAX_LENGTH)
		.optional()
		.describe(
			'Optional AI provider ID or name (for example, "kilo", "anthropic", "openai") to disambiguate the model.',
		),
	variant: z
		.string()
		.trim()
		.min(1)
		.max(AGENT_VARIANT_MAX_LENGTH)
		.optional()
		.describe(
			'Optional reasoning effort / variant supported by the model (for example, "low", "medium", "high").',
		),
};

export const listModelsInput = z.object({
	query: z
		.string()
		.trim()
		.min(1)
		.max(AGENT_MODEL_MAX_LENGTH)
		.optional()
		.describe(
			'Optional case-insensitive search across model names and IDs (for example, "opus", "gpt 5", "gemini pro").',
		),
	provider: z
		.string()
		.trim()
		.min(1)
		.max(AGENT_PROVIDER_MAX_LENGTH)
		.optional()
		.describe(
			'Optional AI provider ID or name to filter results (for example, "kilo", "anthropic", "openai").',
		),
	limit: z
		.number()
		.int()
		.min(1)
		.max(LIST_MODELS_MAX_LIMIT)
		.optional()
		.describe(
			`Maximum number of models to return (default ${LIST_MODELS_DEFAULT_LIMIT}, max ${LIST_MODELS_MAX_LIMIT}).`,
		),
});
export type ListModelsInput = z.output<typeof listModelsInput>;

export const listedModelSchema = z.object({
	model: z.string().min(1),
	aiProviderId: z.string().min(1),
	modelId: z.string().min(1),
	name: z.string(),
	variants: z.array(z.string()),
	reasoning: z.boolean(),
	free: z.boolean(),
});
export type ListedModel = z.output<typeof listedModelSchema>;

export const listModelsResultSchema = z.object({
	ready: z.boolean(),
	models: z.array(listedModelSchema),
	total: z.number().int().nonnegative(),
	truncated: z.boolean(),
});
export type ListModelsResult = z.output<typeof listModelsResultSchema>;

export const resolvedAgentModelSchema = z.object({
	aiProviderId: z.string().min(1),
	modelId: z.string().min(1),
	name: z.string().optional(),
	variant: z.string().min(1).optional(),
});
export type ResolvedAgentModel = z.output<typeof resolvedAgentModelSchema>;

export const openAgentInput = z.object({
	title: z
		.string()
		.trim()
		.min(1)
		.max(AGENT_TITLE_MAX_LENGTH)
		.optional()
		.describe("Optional tab title for the new agent pane."),
	draft: z
		.string()
		.trim()
		.min(1)
		.max(AGENT_PROMPT_MAX_LENGTH)
		.optional()
		.describe(
			"Optional initial draft text pre-filled in the new pane's composer for the user to review and send.",
		),
	agent: z
		.string()
		.trim()
		.min(1)
		.max(AGENT_MODE_MAX_LENGTH)
		.optional()
		.describe("Optional agent mode name to pre-select (for example, code, architect, ask)."),
	...modelChoiceFields,
	placement: peerAgentPlacementSchema
		.optional()
		.describe(
			'Where to place the new agent pane: "group" opens a new side-by-side tab group (default); "tab" adds a tab to the active group.',
		),
});
export type OpenAgentInput = z.output<typeof openAgentInput>;

export const startAgentInput = z.object({
	prompt: z
		.string()
		.trim()
		.min(1)
		.max(AGENT_PROMPT_MAX_LENGTH)
		.describe("Initial prompt to send to the new peer agent immediately."),
	title: z
		.string()
		.trim()
		.min(1)
		.max(AGENT_TITLE_MAX_LENGTH)
		.optional()
		.describe("Optional title for the new peer chat and its tab."),
	agent: z
		.string()
		.trim()
		.min(1)
		.max(AGENT_MODE_MAX_LENGTH)
		.optional()
		.describe("Optional agent mode name (for example, code, architect, ask)."),
	...modelChoiceFields,
	placement: peerAgentPlacementSchema
		.optional()
		.describe(
			'Where to place the new agent pane: "group" opens a new side-by-side tab group (default); "tab" adds a tab to the active group.',
		),
	activate: z
		.boolean()
		.optional()
		.describe(
			"Whether to move keyboard/tab focus to the newly opened agent pane (defaults to false so the current pane keeps focus).",
		),
});
export type StartAgentInput = z.output<typeof startAgentInput>;

export const peerAgentResultSchema = z.object({
	workSessionId: z.string().min(1),
	paneId: z.string().min(1),
	title: z.string(),
	chatId: z.string().min(1).optional(),
	placement: peerAgentPlacementSchema.optional(),
	model: resolvedAgentModelSchema.optional(),
});
export type PeerAgentResult = z.output<typeof peerAgentResultSchema>;

/** Reads `open_agent` args leniently for UI rendering; persisted history is untrusted. */
export function readOpenAgentArgs(args: unknown): OpenAgentInput | undefined {
	const parsed = openAgentInput.safeParse(args);
	return parsed.success ? parsed.data : undefined;
}

/** Reads `start_agent` args leniently for UI rendering; persisted history is untrusted. */
export function readStartAgentArgs(args: unknown): StartAgentInput | undefined {
	const parsed = startAgentInput.safeParse(args);
	return parsed.success ? parsed.data : undefined;
}

/** Reads a peer agent tool result (object or JSON string) leniently for UI rendering. */
export function readPeerAgentResult(result: unknown): PeerAgentResult | undefined {
	let candidate: unknown = result;
	if (typeof candidate === "string") {
		try {
			candidate = JSON.parse(candidate);
		} catch {
			return undefined;
		}
	}
	const parsed = peerAgentResultSchema.safeParse(candidate);
	return parsed.success ? parsed.data : undefined;
}
