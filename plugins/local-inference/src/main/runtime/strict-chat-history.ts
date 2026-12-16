/**
 * Rewrites an OpenAI chat history for models whose chat template only takes
 * alternating user/assistant turns (Gemma's raises "Conversation roles must
 * alternate…"). A chat that used tools, e.g. with another model before the
 * switch, carries assistant `tool_calls`, `tool` results and back-to-back
 * assistant steps; here tool calls and results become plain text, every
 * system message joins one leading system message, and consecutive turns of
 * one role merge. What was said and done stays readable to the model.
 */

type ContentPart = { readonly type: string; readonly text?: string } & Record<string, unknown>;
type Message = Record<string, unknown> & { readonly role?: unknown; readonly content?: unknown };

/** llama.cpp's errors when a model's chat template cannot render the request. */
const TEMPLATE_ERROR =
	/roles must alternate|unable to generate parser for this template|jinja exception|chat template/i;

export function isChatTemplateError(text: string): boolean {
	return TEMPLATE_ERROR.test(text);
}

function contentParts(content: unknown): ContentPart[] {
	if (typeof content === "string") return content ? [{ type: "text", text: content }] : [];
	if (!Array.isArray(content)) return [];
	return content.filter(
		(part): part is ContentPart =>
			part !== null && typeof part === "object" && typeof part.type === "string",
	);
}

/** Text-only content joins into one string; anything else (images) stays a part list. */
function joinParts(parts: readonly ContentPart[]): string | ContentPart[] {
	if (parts.every((part) => part.type === "text")) {
		return parts
			.map((part) => part.text ?? "")
			.filter(Boolean)
			.join("\n\n");
	}
	return [...parts];
}

function toolCallNames(message: Message): Map<string, string> {
	const names = new Map<string, string>();
	if (!Array.isArray(message.tool_calls)) return names;
	for (const call of message.tool_calls as Array<Record<string, unknown>>) {
		const fn = call?.function as { name?: unknown } | undefined;
		if (typeof call?.id === "string" && typeof fn?.name === "string") names.set(call.id, fn.name);
	}
	return names;
}

function describeToolCalls(message: Message): ContentPart[] {
	if (!Array.isArray(message.tool_calls)) return [];
	return (message.tool_calls as Array<Record<string, unknown>>).map((call) => {
		const fn = (call?.function ?? {}) as { name?: unknown; arguments?: unknown };
		const name = typeof fn.name === "string" ? fn.name : "a tool";
		const args = typeof fn.arguments === "string" && fn.arguments ? ` with ${fn.arguments}` : "";
		return { type: "text", text: `[Called tool ${name}${args}]` };
	});
}

/** Each message as plain user/assistant/system parts, in order. */
function plainTurns(messages: readonly Message[]): Array<{ role: string; parts: ContentPart[] }> {
	const names = new Map<string, string>();
	return messages.flatMap((message) => {
		const role = typeof message.role === "string" ? message.role : "user";
		if (role === "assistant") {
			for (const [id, name] of toolCallNames(message)) names.set(id, name);
			return [{ role, parts: [...describeToolCalls(message), ...contentParts(message.content)] }];
		}
		if (role === "tool" || role === "function") {
			const id = typeof message.tool_call_id === "string" ? message.tool_call_id : "";
			const name = names.get(id) ?? (typeof message.name === "string" ? message.name : "a tool");
			const result = joinParts(contentParts(message.content));
			const text = typeof result === "string" ? result : "(non-text result)";
			return [
				{ role: "user", parts: [{ type: "text", text: `[Result of tool ${name}]\n${text}` }] },
			];
		}
		return [
			{
				role: role === "system" || role === "developer" ? "system" : "user",
				parts: contentParts(message.content),
			},
		];
	});
}

/** Clients may send entries that are not message objects (`null`, strings…). */
function isMessage(message: unknown): message is Message {
	return message !== null && typeof message === "object" && !Array.isArray(message);
}

export function strictChatHistory(messages: readonly unknown[]): Message[] {
	const turns = plainTurns(messages.filter(isMessage));
	const systemParts = turns.filter((turn) => turn.role === "system").flatMap((turn) => turn.parts);
	const merged: Array<{ role: string; parts: ContentPart[] }> = [];
	for (const turn of turns) {
		if (turn.role === "system" || turn.parts.length === 0) continue;
		const previous = merged.at(-1);
		if (previous?.role === turn.role) previous.parts.push(...turn.parts);
		else merged.push({ role: turn.role, parts: [...turn.parts] });
	}
	// Strict templates count turns from a user one; keep the assistant's opening words.
	if (merged[0]?.role === "assistant") {
		merged.unshift({ role: "user", parts: [{ type: "text", text: "[Conversation continues]" }] });
	}
	return [
		...(systemParts.length > 0 ? [{ role: "system", content: joinParts(systemParts) }] : []),
		...merged.map((turn) => ({ role: turn.role, content: joinParts(turn.parts) })),
	];
}

/** True when `messages` has anything a strict template would reject. */
export function needsStrictHistory(messages: readonly unknown[]): boolean {
	// The turn before the first one counts as the assistant's, so it must be the user's.
	let previous: unknown = "assistant";
	let seenTurn = false;
	for (const message of messages) {
		if (!isMessage(message)) return true;
		if (message.role === "system") {
			if (seenTurn) return true;
			continue;
		}
		seenTurn = true;
		if (message.role !== "user" && message.role !== "assistant") return true;
		if (message.tool_calls !== undefined || message.role === previous) return true;
		previous = message.role;
	}
	return false;
}
