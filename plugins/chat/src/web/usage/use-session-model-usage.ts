import type { SessionMessageInfo } from "@kilocode/client";

import { useChatSessionId, useChatSessionTree } from "../runtime/store/chat-session";
import { useSessionSlice } from "../runtime/store/hooks";
import { useChatModelSelection } from "../selection/ChatModelSelectionContext";
import {
	fallbackTotalsFromMessages,
	lastAssistantCost,
	lastAssistantTokens,
	sessionModelUsageOf,
	toComposerUsageView,
	type ComposerUsageView,
	type SessionModelUsage,
	type ThreadUsageMessage,
} from "./session-model-usage";

const usageByState = new WeakMap<object, SessionModelUsage>();
const usageMessagesByList = new WeakMap<readonly SessionMessageInfo[], ThreadUsageMessage[]>();

/** A transcript's steps in the shape the usage helpers read (cost and tokens as custom metadata). */
function usageMessagesOf(messages: readonly SessionMessageInfo[]): readonly ThreadUsageMessage[] {
	const cached = usageMessagesByList.get(messages);
	if (cached) return cached;
	const usage = messages.flatMap((message): ThreadUsageMessage[] =>
		message.type === "assistant"
			? [
					{
						role: "assistant",
						id: message.id,
						metadata: { custom: { cost: message.cost, tokens: message.tokens } },
					},
				]
			: [],
	);
	usageMessagesByList.set(messages, usage);
	return usage;
}

const NO_MESSAGES: readonly ThreadUsageMessage[] = [];

export function useComposerUsageView(): ComposerUsageView | undefined {
	const sessionId = useChatSessionId();
	const tree = useChatSessionTree();
	const messages = useSessionSlice(
		sessionId,
		(session) => usageMessagesOf(session.messages),
		NO_MESSAGES,
	);
	const { model, catalog } = useChatModelSelection();
	if (!sessionId || !tree) return undefined;
	let usage = usageByState.get(tree);
	if (!usage) {
		usage = sessionModelUsageOf(tree);
		usageByState.set(tree, usage);
	}
	const tokens = lastAssistantTokens(messages);
	const contextWindow = catalog?.models.find(
		(entry) => entry.providerID === model?.providerID && entry.modelID === model?.modelID,
	)?.contextWindow;

	return toComposerUsageView({
		usage,
		fallback: fallbackTotalsFromMessages(messages),
		...(tokens === undefined ? {} : { tokens }),
		contextWindow,
		catalog: catalog?.models,
		runCost: lastAssistantCost(messages),
	});
}
