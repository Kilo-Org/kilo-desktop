import type { ToolCategory } from "../../contracts";
import { getToolCategory, isDelegationTool } from "../tools/tool-categories";

/**
 * Detects a settled turn whose reply claims finished work ("Feature added;
 * tests passing") although the turn changed nothing and ran nothing. The claim
 * check is a deliberately small phrase heuristic: the note it drives only
 * states facts about the turn, so a rare false match is harmless.
 */

/** Structural view of an assistant-ui message part, so the helpers stay pure. */
export interface TurnPart {
	readonly type: string;
	readonly text?: string | undefined;
	readonly toolName?: string | undefined;
	readonly result?: unknown;
	readonly isError?: boolean | undefined;
}

export interface TurnStatus {
	readonly type: string;
	readonly reason?: string | undefined;
}

const READ_ONLY_CATEGORIES: ReadonlySet<ToolCategory> = new Set([
	"reading",
	"searching",
	"web",
	"planning",
	"asking",
	"skill",
]);

const DONE_VERBS =
	"added|implemented|fixed|updated|created|completed|finished|changed|refactored|wrote|written|removed|renamed|installed";

/**
 * Completion-claim phrases, matched per sentence of the turn's last reply.
 * Questions are skipped, and so is a match preceded in its sentence by a
 * hedge (see {@link HEDGE_BEFORE_CLAIM}).
 */
export const COMPLETION_CLAIM_PATTERNS: readonly RegExp[] = [
	// "I've added…", "I have now implemented…", "I fixed…"
	new RegExp(
		String.raw`\bI(?:'ve|’ve| have)?\s+(?:now\s+|just\s+|also\s+|successfully\s+)?(?:${DONE_VERBS})\b`,
		"i",
	),
	// "…has been added", "changes have been made"
	new RegExp(String.raw`\b(?:has|have)\s+been\s+(?:successfully\s+)?(?:${DONE_VERBS}|made)\b`, "i"),
	// "Feature added", "Bug fixed", "Tests updated"
	new RegExp(
		String.raw`\b(?:feature|function|method|bug|fix|change|changes|tests?|file|files|component|code|implementation|endpoint|support|readme|docs)\s+(?:is\s+|are\s+|now\s+)?(?:${DONE_VERBS}|done)\b`,
		"i",
	),
	// A result line: "Added a retry option", "Fixed the parser"
	new RegExp(String.raw`^(?:${DONE_VERBS})\b`, "i"),
	// "All tests pass", "tests are passing", "Tests passed"
	/\btests?\s+(?:are\s+|now\s+|all\s+)*(?:pass|passes|passing|passed|succeed|succeeded|green)\b/i,
	// "Done.", "All done!"
	/^(?:all\s+)?done\b/i,
	/\ball set\b/i,
];

/** Words that turn a following claim into a plan, condition or instruction. */
const HEDGE_BEFORE_CLAIM =
	/\b(?:will|would|should|could|can|might|may|need|needs|going|let|if|once|until|when|unless|make sure|ensure|to)\b|'ll\b|’ll\b/i;

const MARKDOWN_LINE_PREFIX = /^(?:[#>*\-+\s]|\d+[.)]\s|\*\*|__)+/;

function sentences(text: string): string[] {
	return text
		.split(/\n+|(?<=[.!?;])\s+/)
		.map((sentence) => sentence.replace(MARKDOWN_LINE_PREFIX, "").replaceAll(/[*_`]/g, "").trim())
		.filter(Boolean);
}

function sentenceClaimsCompletion(sentence: string): boolean {
	if (sentence.endsWith("?")) return false;
	return COMPLETION_CLAIM_PATTERNS.some((pattern) => {
		const match = pattern.exec(sentence);
		if (!match) return false;
		return !HEDGE_BEFORE_CLAIM.test(sentence.slice(0, match.index));
	});
}

/** True when the reply says, in first person or result form, that work is finished. */
export function claimsCompletion(text: string): boolean {
	return sentences(text).some(sentenceClaimsCompletion);
}

function isWorkTool(toolName: string): boolean {
	if (isDelegationTool(toolName)) return true;
	const category = getToolCategory(toolName);
	// Unknown and MCP tools count as work, to avoid false flags.
	return category === undefined || !READ_ONLY_CATEGORIES.has(category);
}

/** True when the turn has a successful tool call that can change something. */
export function turnDidWork(parts: readonly TurnPart[]): boolean {
	return parts.some(
		(part) =>
			part.type === "tool-call" &&
			part.result !== undefined &&
			part.isError !== true &&
			typeof part.toolName === "string" &&
			isWorkTool(part.toolName),
	);
}

function lastReplyText(parts: readonly TurnPart[]): string | undefined {
	for (let index = parts.length - 1; index >= 0; index--) {
		const part = parts[index]!;
		if (part.type === "text" && part.text?.trim()) return part.text;
	}
	return undefined;
}

/**
 * A finished turn whose last reply claims completion with no work behind it.
 * Running, stopped, failed or waiting turns never qualify.
 */
export function isUnverifiedCompletion(
	parts: readonly TurnPart[],
	status: TurnStatus | undefined,
): boolean {
	if (status?.type !== "complete") return false;
	const reply = lastReplyText(parts);
	return reply !== undefined && !turnDidWork(parts) && claimsCompletion(reply);
}
