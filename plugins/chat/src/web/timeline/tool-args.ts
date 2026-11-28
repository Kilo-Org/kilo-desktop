import type { SessionMessageAssistantTool } from "@kilocode/client";

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/** A tool call's input; a streaming call's partial JSON parsed when it parses. */
export function toolArgs(
	tool: Pick<SessionMessageAssistantTool, "state">,
): Record<string, unknown> {
	const input = tool.state.input;
	if (isRecord(input)) return input;
	if (typeof input === "string" && input.length > 0) {
		try {
			const parsed: unknown = JSON.parse(input);
			if (isRecord(parsed)) return parsed;
		} catch {
			// Still streaming.
		}
	}
	return {};
}
