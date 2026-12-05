import { useChatSessionId, useChatSessionTree } from "../runtime/store/chat-session";
import { useChatModelSelection } from "../selection/ChatModelSelectionContext";
import {
	lastAssistantCost,
	lastAssistantTokens,
	sessionModelUsageOf,
	toComposerUsageView,
	type ComposerUsageView,
	type SessionModelUsage,
} from "./session-model-usage";

const usageByState = new WeakMap<object, SessionModelUsage>();

export function useComposerUsageView(): ComposerUsageView | undefined {
	const sessionId = useChatSessionId();
	const tree = useChatSessionTree();
	const { model, catalog } = useChatModelSelection();
	if (!sessionId || !tree) return undefined;
	let usage = usageByState.get(tree);
	if (!usage) {
		usage = sessionModelUsageOf(tree);
		usageByState.set(tree, usage);
	}
	const messages = tree.session.messages;
	const tokens = lastAssistantTokens(messages);
	const contextWindow = catalog?.models.find(
		(entry) => entry.providerID === model?.providerID && entry.modelID === model?.modelID,
	)?.contextWindow;

	return toComposerUsageView({
		usage,
		...(tokens === undefined ? {} : { tokens }),
		contextWindow,
		catalog: catalog?.models,
		runCost: lastAssistantCost(messages),
	});
}
