import type { PromptChatInput } from "@kilo-desktop/plugin-core/contracts";

import type { QueuedPrompt } from "../contracts";

/** A prepared prompt as `kilo.core/chats` `prompt` takes it. */
export function promptInput(chatId: string, prompt: QueuedPrompt): PromptChatInput {
	const { textParts, attachmentParts, agent, model, variant, system, command } = prompt;
	return {
		chatId,
		parts: [...textParts, ...attachmentParts],
		...(agent ? { agent } : {}),
		...(model ? { model: { ...model, ...(variant ? { variant } : {}) } } : {}),
		...(system ? { system } : {}),
		...(command ? { command } : {}),
	};
}
