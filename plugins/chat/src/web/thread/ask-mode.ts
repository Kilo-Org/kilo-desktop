import { getToolCategory } from "../tools/tool-categories";
import { commandWritesFiles } from "./command-writes-files";
import {
	isActionRefusal,
	isUnverifiedCompletion,
	isWorkTool,
	lastReplyText,
	sentences,
	turnDidWork,
	type TurnPart,
	type TurnStatus,
} from "./unverified-completion";

/** Kilo's read-only agent. */
export const ASK_AGENT = "ask";

/**
 * "Switch to Code mode", "switching to a different agent": Kilo's Ask prompt
 * tells the agent to suggest this when a request needs changes. Offers count,
 * so unlike a refusal it may be a question.
 */
const SUGGESTS_CODE_AGENT =
	/\bswitch(?:ing)?\s+(?:over\s+|back\s+)?to\s+(?:an?\s+|the\s+)?(?:code|coding|build|different|another|write|edit)(?:-\w+)*(?:\s+[\w-]+){0,2}?\s+(?:agent|mode)\b/i;

/**
 * "The file could not be created", "Failed to write kilo.txt". Also how one
 * explains an error message, so it counts only after a blocked or failed call.
 */
const CHANGE_DID_NOT_HAPPEN =
	/\b(?:could|can|was|were)(?:\s*not|n['’]t)\s+(?:be\s+)?(?:created|written|saved|added|updated|changed|modified|edited|deleted|removed|renamed|moved)\b|\b(?:failed|unable)\s+to\s+(?:create|write|save|add|update|change|modify|edit|delete|remove|rename|move)\b/i;

/** Ask only runs read-only commands, so there they are no sign of work. */
const withoutCommands = (parts: readonly TurnPart[]) =>
	parts.filter(
		(part) =>
			!(
				part.type === "tool-call" &&
				part.toolName &&
				getToolCategory(part.toolName) === "terminal"
			),
	);

/** "If you'd like edits, switch to Code" introduces Ask; nobody asked for a change. */
const ONLY_IF_WANTED = /\b(?:if|when|whenever)\s+you\b/i;

function suggestsCodeAgent(reply: string): boolean {
	return sentences(reply).some(
		(sentence) => SUGGESTS_CODE_AGENT.test(sentence) && !ONLY_IF_WANTED.test(sentence),
	);
}

/** True when a turn run by `agent` has a successful tool call that can change something. */
export function turnChangedFiles(parts: readonly TurnPart[], agent: string | undefined): boolean {
	return turnDidWork(agent === ASK_AGENT ? withoutCommands(parts) : parts);
}

/** True when a call that could change something failed or was blocked. */
export function turnTriedToAct(parts: readonly TurnPart[]): boolean {
	return parts.some(
		(part) =>
			part.type === "tool-call" &&
			part.isError === true &&
			typeof part.toolName === "string" &&
			isWorkTool(part.toolName),
	);
}

/** True when Ask stopped a command meant to change files. */
function writeWasBlocked(parts: readonly TurnPart[]): boolean {
	return parts.some((part) => {
		if (part.type !== "tool-call" || part.isError !== true) return false;
		const command = (part.args as { command?: unknown } | undefined)?.command;
		return typeof command === "string" && commandWritesFiles(command);
	});
}

/**
 * Why a finished Ask turn needs an agent that can change files: it said it
 * can't act ("refusal"), or claims work Ask can't have done ("claim").
 *
 * A blocked write is a reason whatever the reply says, as small models word it
 * in ways no phrase list covers. Other blocked commands are not: Ask blocks all
 * it doesn't know to be read-only, and most of those only look something up.
 */
export function askTurnNeedsCode(
	parts: readonly TurnPart[],
	status: TurnStatus | undefined,
): "refusal" | "claim" | null {
	const checked = withoutCommands(parts);
	if (status?.type !== "complete" || turnDidWork(checked)) return null;
	if (writeWasBlocked(parts)) return "refusal";
	const reply = lastReplyText(checked)?.replaceAll(/[*_`]/g, "") ?? "";
	if (isActionRefusal(checked, status) || suggestsCodeAgent(reply)) return "refusal";
	if (turnTriedToAct(parts) && sentences(reply).some((line) => CHANGE_DID_NOT_HAPPEN.test(line))) {
		return "refusal";
	}
	return isUnverifiedCompletion(checked, status) ? "claim" : null;
}
