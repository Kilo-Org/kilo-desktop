import { z } from "zod";

/**
 * In-session peer agent tools (`open_agent` and `start_agent`), allowing an
 * agent to open another `kilo.chat/agent` pane (or tab group) inside the
 * calling chat's work session.
 *
 * - `open_agent` (`approval: "auto"`): opens a blank or draft-prefilled agent
 *   pane for the user — never starts an autonomous LLM turn.
 * - `start_agent` (`approval: "ask"`): creates a peer chat in the calling work
 *   session, opens its agent pane, and dispatches an initial prompt (optionally
 *   resolving an informal model, provider, or reasoning-effort request). With
 *   `workSessionId`, it does so in a work session the caller opened with
 *   kilo.work-sessions' `open_work_session` instead.
 */

export const OPEN_AGENT_TOOL_ID = "open_agent";
export const OPEN_AGENT_TOOL_NAME = "desktop_chat_open_agent";

export const START_AGENT_TOOL_ID = "start_agent";
export const START_AGENT_TOOL_NAME = "desktop_chat_start_agent";

export const PEER_AGENT_TOOL_RENDERER_ID = "peer-agent";
export const START_AGENT_PERMISSION_RENDERER_ID = "start-agent";
/** Draws kilo.work-sessions' `open_work_session` calls and permission requests. */
export const OPEN_WORK_SESSION_RENDERER_ID = "open-work-session";

export const AGENT_TITLE_MAX_LENGTH = 200;
export const AGENT_PROMPT_MAX_LENGTH = 50_000;
export const AGENT_MODE_MAX_LENGTH = 100;
export const AGENT_MODEL_MAX_LENGTH = 200;
export const AGENT_PROVIDER_MAX_LENGTH = 100;
export const AGENT_VARIANT_MAX_LENGTH = 100;

export const peerAgentPlacementSchema = z.enum(["group", "tab"]);
export type PeerAgentPlacement = z.output<typeof peerAgentPlacementSchema>;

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
	model: z
		.string()
		.trim()
		.min(1)
		.max(AGENT_MODEL_MAX_LENGTH)
		.optional()
		.describe(
			'Optional model name, informal query, model ID, or <provider>/<model> requested by the user (for example, "opus", "claude sonnet", "gpt 5", "anthropic/claude-sonnet"). Omit to use the user\'s default model.',
		),
	provider: z
		.string()
		.trim()
		.min(1)
		.max(AGENT_PROVIDER_MAX_LENGTH)
		.optional()
		.describe(
			'Optional AI provider ID or display name (for example, "kilo", "anthropic", "openai") to disambiguate the model or pick that provider\'s default model.',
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
	placement: peerAgentPlacementSchema
		.optional()
		.describe(
			'Where to place the new agent pane: "group" opens a new side-by-side tab group (default); "tab" adds a tab to the active group.',
		),
	activate: z
		.boolean()
		.optional()
		.describe(
			"Whether to move keyboard/tab focus to the newly opened agent pane (defaults to false so the current pane keeps focus). With workSessionId, also switches to that session.",
		),
	workSessionId: z
		.string()
		.trim()
		.min(1)
		.max(200)
		.optional()
		.describe(
			"Start the agent in this session instead of the calling chat's: a workSessionId that desktop_work_sessions_open_work_session returned to you.",
		),
});
export type StartAgentInput = z.output<typeof startAgentInput>;

export const peerAgentResultSchema = z.object({
	workSessionId: z.string().min(1),
	paneId: z.string().min(1),
	title: z.string(),
	chatId: z.string().min(1).optional(),
	model: resolvedAgentModelSchema.optional(),
	placement: peerAgentPlacementSchema.optional(),
});
export type PeerAgentResult = z.output<typeof peerAgentResultSchema>;

export interface OpenAgentArgsPreview {
	readonly title?: string;
	readonly draft?: string;
	readonly placement?: PeerAgentPlacement;
}

export interface StartAgentArgsPreview {
	readonly prompt?: string;
	readonly title?: string;
	readonly agent?: string;
	readonly model?: string;
	readonly provider?: string;
	readonly variant?: string;
	readonly placement?: PeerAgentPlacement;
	readonly activate?: boolean;
	readonly workSessionId?: string;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
	return typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: undefined;
}

function readTrimmedString(value: unknown): string | undefined {
	if (typeof value !== "string") return undefined;
	const trimmed = value.trim();
	return trimmed.length > 0 ? trimmed : undefined;
}

function readPlacement(value: unknown): PeerAgentPlacement | undefined {
	return value === "group" || value === "tab" ? value : undefined;
}

/**
 * Reads `open_agent` args leniently per field for UI rendering so one malformed
 * optional property does not discard the rest of the preview.
 */
export function readOpenAgentArgs(args: unknown): OpenAgentArgsPreview | undefined {
	const record = asRecord(args);
	if (!record) return undefined;
	const title = readTrimmedString(record.title);
	const draft = readTrimmedString(record.draft);
	const placement = readPlacement(record.placement);
	if (!title && !draft && !placement) return undefined;
	return {
		...(title ? { title } : {}),
		...(draft ? { draft } : {}),
		...(placement ? { placement } : {}),
	};
}

/**
 * Reads `start_agent` args leniently per field for UI rendering so a partial or
 * invalid optional field never blanks out the approval card.
 */
export function readStartAgentArgs(args: unknown): StartAgentArgsPreview | undefined {
	const record = asRecord(args);
	if (!record) return undefined;
	const prompt = readTrimmedString(record.prompt);
	const title = readTrimmedString(record.title);
	const agent = readTrimmedString(record.agent);
	const model = readTrimmedString(record.model);
	const provider = readTrimmedString(record.provider);
	const variant = readTrimmedString(record.variant);
	const placement = readPlacement(record.placement);
	const activate = typeof record.activate === "boolean" ? record.activate : undefined;
	const workSessionId = readTrimmedString(record.workSessionId);
	if (
		!prompt &&
		!title &&
		!agent &&
		!model &&
		!provider &&
		!variant &&
		!placement &&
		!workSessionId &&
		activate === undefined
	) {
		return undefined;
	}
	return {
		...(prompt ? { prompt } : {}),
		...(title ? { title } : {}),
		...(agent ? { agent } : {}),
		...(model ? { model } : {}),
		...(provider ? { provider } : {}),
		...(variant ? { variant } : {}),
		...(placement ? { placement } : {}),
		...(activate !== undefined ? { activate } : {}),
		...(workSessionId ? { workSessionId } : {}),
	};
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
