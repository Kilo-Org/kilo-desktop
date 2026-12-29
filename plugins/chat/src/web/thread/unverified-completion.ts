import type { ToolCategory } from "../../contracts";
import { getToolCategory, isDelegationTool } from "../tools/tool-categories";

/**
 * Detects a settled turn whose reply claims finished work ("Feature added;
 * tests passing") although the turn changed nothing and ran nothing. The claim
 * check is a deliberately small phrase heuristic: the note it drives only
 * states facts about the turn, so a rare false match is harmless. The note is
 * only shown for a chat-only model (coding tools off), where it also follows
 * an honest refusal ("I can't create the README.md file."), see
 * {@link isActionRefusal}. A model with tools gets no note: its claims are only
 * counted (`completion-claimed`), to learn how often one is false first.
 */

/** Structural view of an assistant-ui message part, so the helpers stay pure. */
export interface TurnPart {
	readonly type: string;
	readonly text?: string | undefined;
	readonly toolName?: string | undefined;
	readonly args?: unknown;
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
 * hedge (see {@link isHedged}).
 */
export const COMPLETION_CLAIM_PATTERNS: readonly RegExp[] = [
	// "I've added…", "I have now implemented…", "I fixed…"
	new RegExp(
		String.raw`\bI(?:'ve|’ve| have)?\s+(?:now\s+|just\s+|also\s+|successfully\s+)?(?:${DONE_VERBS})\b`,
		"gi",
	),
	// "…has been added", "changes have been made"
	new RegExp(
		String.raw`\b(?:has|have)\s+been\s+(?:successfully\s+)?(?:${DONE_VERBS}|made)\b`,
		"gi",
	),
	// "Feature added", "Bug fixed", "Tests updated"
	new RegExp(
		String.raw`\b(?:feature|function|method|bug|fix|change|changes|tests?|file|files|component|code|implementation|endpoint|support|readme|docs)\s+(?:is\s+|are\s+|now\s+)?(?:${DONE_VERBS}|done)\b`,
		"gi",
	),
	// "File kilo.txt created", but not "the file kilo.txt created by the build script"
	new RegExp(
		String.raw`\bfile\s+(?:named\s+|called\s+)?["'“‘]?[\w./\\~-]*\.\w+["'”’]?\s+(?:is\s+)?(?:now\s+)?(?:successfully\s+)?(?:${DONE_VERBS})\b(?!\s+by\s+(?:the|an?)\b)`,
		"gi",
	),
	// A result line: "Added a retry option", "Fixed the parser"
	new RegExp(String.raw`^(?:${DONE_VERBS})\b`, "gi"),
	// "All tests pass", "tests are passing", "Tests passed"
	/\btests?\s+(?:are\s+|now\s+|all\s+)*(?:pass|passes|passing|passed|succeed|succeeded|green)\b/gi,
	// "Done.", "All done!"
	/^(?:all\s+)?done\b/gi,
	/\ball set\b/gi,
];

/**
 * Conditions, plans and instructions make every claim after them in the
 * sentence hypothetical, across clauses: "Make sure lint and tests pass",
 * "You need to update the mock so the tests pass". "To" counts at the start
 * ("To add X, …") or as a purpose ("Run it to confirm the tests pass"), so
 * "I don't have access to your repo, but I've updated it" stays a claim.
 * "Can't" is a denial, scoped to its clause like the other negations.
 */
const HEDGE_BEFORE_CLAIM =
	/\b(?:if|once|until|when|unless|whether|will|would|should|could|can(?!['’]t)|might|may|need|needs|going|let|make sure|ensure)\b|\bto\s+(?:confirm|verify|check|see|make|ensure|get|keep)\b|['’]ll\b|^\s*to\b/i;

/**
 * Denials only cancel a claim in their own clause: "No changes have been
 * made" is not a claim, but "No problem, I've added it" is.
 */
const NEGATION_IN_CLAUSE = /\b(?:no|not|cannot|cant|nothing|none|never|neither|nor)\b|n['’]t\b/i;

const CLAUSE_BREAK = /[,:—–]|\b(?:but|so|and|then)\b/i;

function isHedged(beforeClaim: string): boolean {
	const clause = beforeClaim.split(CLAUSE_BREAK).at(-1) ?? beforeClaim;
	return HEDGE_BEFORE_CLAIM.test(beforeClaim) || NEGATION_IN_CLAUSE.test(clause);
}

// CommonMark fences: a backtick opener's info string has no backticks.
const FENCE_OPEN = /^\s{0,3}(`{3,}(?=[^`]*$)|~{3,})/;
const HEADING = /^\s{0,3}#{1,6}(?:\s|$)/;
const BLOCKQUOTE = /^\s{0,3}>/;
const MARKDOWN_LINE_PREFIX = /^(?:[*\-+\s]|\d+[.)]\s)+/;

/** A fence closes only on its own character, at least as long, with nothing after it. */
function closesFence(line: string, opener: string): boolean {
	const match = /^\s{0,3}(`{3,}|~{3,})\s*$/.exec(line);
	return match !== null && match[1]![0] === opener[0] && match[1]!.length >= opener.length;
}

/**
 * The reply's own prose: code blocks (a changelog or commit message the
 * person asked for), headings and quoted text are content, not claims.
 */
function proseLines(text: string): string[] {
	const lines: string[] = [];
	let fence: string | undefined;
	for (const line of text.split("\n")) {
		if (fence !== undefined) {
			if (closesFence(line, fence)) fence = undefined;
			continue;
		}
		const opener = FENCE_OPEN.exec(line)?.[1];
		if (opener !== undefined) {
			fence = opener;
			continue;
		}
		if (HEADING.test(line) || BLOCKQUOTE.test(line)) continue;
		lines.push(line);
	}
	return lines;
}

/** The reply's prose as sentences, without Markdown marks. */
export function sentences(text: string): string[] {
	return proseLines(text)
		.flatMap((line) => line.split(/(?<=[.!?;])\s+/))
		.map((sentence) => sentence.replace(MARKDOWN_LINE_PREFIX, "").replaceAll(/[*_`]/g, "").trim())
		.filter(Boolean);
}

function sentenceClaimsCompletion(sentence: string): boolean {
	if (sentence.endsWith("?")) return false;
	// Every match counts: a denied first clause must not hide a later claim.
	return COMPLETION_CLAIM_PATTERNS.some((pattern) =>
		Array.from(sentence.matchAll(pattern)).some(
			(match) => !isHedged(sentence.slice(0, match.index)),
		),
	);
}

/** True when the reply says, in first person or result form, that work is finished. */
export function claimsCompletion(text: string): boolean {
	return sentences(text).some(sentenceClaimsCompletion);
}

export function isWorkTool(toolName: string): boolean {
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

/*
 * The action must be what the inability governs, not just a later word in the
 * sentence: "I can't wait to run the tests" and "I have no idea which file you
 * mean" are not refusals.
 */
const ACTION_VERB = String.raw`(?:create|edit|write|modify|change|delete|remove|rename|move|update|save|run|execute|install|add|fix)`;
const ACTION_OBJECT = String.raw`(?:files?|commands?|file\s*system|terminal|shell)`;
const FILLER = String.raw`(?:directly|actually|really|personally|access\s+or|access\s+and)`;
// "I can't create…", "I'm unable to directly run…", "I cannot access or modify…"
const CANNOT_ACT = String.raw`\bI(?:\s+(?:can['’]?t|cannot|can\s+not|am\s+(?:unable|not\s+able)\s+to)|['’]m\s+(?:unable|not\s+able)\s+to)(?:\s+${FILLER})*\s+(?:${ACTION_VERB}|access\s+(?:\w+\s+){0,2}?${ACTION_OBJECT})\b`;
// "I don't have access to your files", "I have no ability to create files"
const LACKS_MEANS = String.raw`\bI\s+(?:do\s+not|don['’]t)\s+have|\bI\s+have\s+no`;
const NO_MEANS_TO_ACT = String.raw`(?:${LACKS_MEANS})\s+(?:(?:the|any|direct)\s+)*(?:access|ability|permission|way|tools?)\b(?:\s+(?!but\b|so\b)[\w'’]+){0,4}?\s+(?:${ACTION_VERB}|${ACTION_OBJECT})\b`;
const REFUSES_ACTION = new RegExp(String.raw`${CANNOT_ACT}|${NO_MEANS_TO_ACT}`, "i");

/** True when the reply says, in first person, that it can't change files or run commands. */
export function refusesAction(text: string): boolean {
	return sentences(text).some(
		(sentence) => !sentence.endsWith("?") && REFUSES_ACTION.test(sentence),
	);
}

/**
 * A finished turn whose last reply refuses to change files or run commands,
 * with no work behind it. Only meaningful for a model without tools: one with
 * tools that refuses chose to.
 */
export function isActionRefusal(
	parts: readonly TurnPart[],
	status: TurnStatus | undefined,
): boolean {
	if (status?.type !== "complete") return false;
	const reply = lastReplyText(parts);
	return reply !== undefined && !turnDidWork(parts) && refusesAction(reply);
}

/** The turn's final text, which follows its work. */
export function lastReplyText(parts: readonly TurnPart[]): string | undefined {
	for (let index = parts.length - 1; index >= 0; index--) {
		const part = parts[index]!;
		if (part.type === "text" && part.text?.trim()) return part.text;
	}
	return undefined;
}

/**
 * A finished turn whose last reply claims completion, whether or not work
 * backs it. Running, stopped, failed or waiting turns never qualify.
 */
export function isCompletionClaim(
	parts: readonly TurnPart[],
	status: TurnStatus | undefined,
): boolean {
	if (status?.type !== "complete") return false;
	const reply = lastReplyText(parts);
	return reply !== undefined && claimsCompletion(reply);
}

/** A completion claim ({@link isCompletionClaim}) with no work behind it. */
export function isUnverifiedCompletion(
	parts: readonly TurnPart[],
	status: TurnStatus | undefined,
): boolean {
	return !turnDidWork(parts) && isCompletionClaim(parts, status);
}
