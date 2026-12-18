import type { AgentAccess } from "./agent-access";
import type { AgentDraft } from "./useAgentLibrary";

export interface DraftedAgent {
	readonly title: string;
	readonly description: string;
	readonly prompt: string;
	readonly access: AgentAccess;
	readonly paths: readonly string[];
	readonly mode: AgentDraft["mode"];
}

export const DRAFT_SYSTEM = `You design agents for Kilo, an AI coding assistant. From the person's description, write one agent:
- title: a short name (2-4 words, sentence case).
- description: one sentence saying when to use it; other agents read this to decide when to hand it work.
- prompt: the agent's instructions, in second person: what it does, how it works, what it must not do.
- access: "read-only" unless it must change files; "some-paths" when it should only edit certain files (list globs in paths); "full" only when it needs to edit anything and run commands freely.
- paths: file globs it may edit, only for "some-paths".
- callable: true when other agents should be able to hand it work.
Never grant more access than the description needs.`;

export const DRAFT_SCHEMA = {
	type: "object",
	properties: {
		title: { type: "string" },
		description: { type: "string" },
		prompt: { type: "string" },
		access: { type: "string", enum: ["read-only", "some-paths", "full"] },
		paths: { type: "array", items: { type: "string" } },
		callable: { type: "boolean" },
	},
	required: ["title", "description", "prompt", "access", "paths", "callable"],
	additionalProperties: false,
} as const;

const ACCESS = new Set<AgentAccess>(["read-only", "some-paths", "full"]);
const text = (value: unknown) => (typeof value === "string" ? value.trim() : "");

/**
 * The model's answer as form fields. The answer isn't checked against the
 * schema, so anything missing or unexpected falls back to the safest choice
 * (read only, chat-only); the person reviews every field next anyway.
 */
export function draftFromAnswer(answer: Record<string, unknown>): DraftedAgent {
	const access = ACCESS.has(answer.access as AgentAccess)
		? (answer.access as AgentAccess)
		: "read-only";
	const paths = Array.isArray(answer.paths) ? answer.paths.map(text).filter(Boolean) : [];
	return {
		title: text(answer.title) || "New agent",
		description: text(answer.description),
		prompt: text(answer.prompt),
		access: access === "some-paths" && paths.length === 0 ? "read-only" : access,
		paths: access === "some-paths" ? paths : [],
		mode: answer.callable === true ? "all" : "primary",
	};
}
