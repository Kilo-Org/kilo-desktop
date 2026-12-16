import { useEffect, useState } from "react";

import { useLatestRef } from "@kilo-desktop/ui/hooks/use-latest-ref";

import {
	catalogDefaultAgent,
	DEFAULT_AGENT,
	findCatalogAgent,
	type KiloAgentCatalog,
} from "./agent-catalog";
import {
	ChatSelections,
	SelectionRecords,
	useSelectionRecords,
	type AgentSelectionState as AgentSelection,
} from "./chat-selections";

const DRAFT_SCOPE = "";

export function resolveAgentSelection(
	catalog: KiloAgentCatalog | undefined,
	selectedAgent: string,
): string | undefined {
	if (!catalog) return selectedAgent;
	return (
		findCatalogAgent(catalog, selectedAgent)?.name ??
		findCatalogAgent(catalog, catalogDefaultAgent(catalog))?.name ??
		findCatalogAgent(catalog, DEFAULT_AGENT)?.name ??
		catalog.agents[0]?.name
	);
}

/**
 * The agent a scope's record selects. A chat keeps what Kilo saved for it or
 * the person picked; a draft follows the workspace's default agent until the
 * person picks one (`dirty`), so a default that loads late still applies.
 */
function selectedAgentOf(
	record: AgentSelection | undefined,
	isDraft: boolean,
	defaultAgent: string,
): string {
	if (!record) return defaultAgent;
	if (isDraft && !record.dirty) return defaultAgent;
	return record.agent;
}

/**
 * Thread-scoped agent selection hydrated from Kilo session state.
 * Unsent overrides stay in memory until Kilo persists them with the next prompt.
 * A chat's selection lives in the window's `ChatSelections` (`chats`), so it
 * survives its pane; a draft's lives in the hook. A chat's agent is, in order:
 * the person's pick, the agent Kilo saved for it, the workspace's
 * `default_agent` (`catalog.defaultAgent`), then `DEFAULT_AGENT`.
 */
export function useAgentSelection(
	catalog: KiloAgentCatalog | undefined,
	threadId?: string,
	chats?: ChatSelections,
	initialDraftAgent?: string,
) {
	const scope = threadId ?? DRAFT_SCOPE;
	const isDraft = threadId === undefined;
	const [ownChats] = useState(() => new ChatSelections());
	const chatAgents = (chats ?? ownChats).agents;
	const [drafts] = useState(() => new SelectionRecords<AgentSelection>());
	const store = isDraft ? drafts : chatAgents;
	const selections = useSelectionRecords(store);
	const defaultAgent = (isDraft && initialDraftAgent) || catalogDefaultAgent(catalog);
	const selectedAgent = selectedAgentOf(selections[scope], isDraft, defaultAgent);
	const selectedAgentRef = useLatestRef(selectedAgent);
	const catalogRef = useLatestRef(catalog);

	const setAgent = (nextAgent: string) => {
		selectedAgentRef.current = nextAgent;
		store.update((current) => ({
			...current,
			[scope]: { agent: nextAgent, dirty: true },
		}));
	};
	const getAgent = () => resolveAgentSelection(catalogRef.current, selectedAgentRef.current);
	const agent = resolveAgentSelection(catalog, selectedAgent);

	// Pin the selection to the agent it resolves to in the catalog. The
	// selection may live in the window's shared store, which a render must not write.
	useEffect(() => {
		if (!agent || agent === selectedAgent) return;
		store.update((current) => ({
			...current,
			[scope]: { agent, dirty: true },
		}));
	}, [agent, selectedAgent, scope, store]);

	const resetAgent = () => {
		setAgent(catalogDefaultAgent(catalogRef.current));
	};
	const resetDraftAgent = () => {
		const nextDefault = catalogDefaultAgent(catalogRef.current);
		drafts.update((current) => ({
			...current,
			[DRAFT_SCOPE]: { agent: nextDefault, dirty: false },
		}));
		if (isDraft) selectedAgentRef.current = nextDefault;
	};
	const hydrateThreadAgent = (id: string, nextAgent: string) => {
		chatAgents.update((current) => {
			const existing = current[id];
			if (existing?.dirty && existing.agent !== nextAgent) return current;
			if (existing?.agent === nextAgent && !existing.dirty) return current;
			return {
				...current,
				[id]: { agent: nextAgent, dirty: false },
			};
		});
	};
	const promoteDraftAgent = (id: string) => {
		const draft = drafts.getSnapshot()[DRAFT_SCOPE];
		const nextDefault = catalogDefaultAgent(catalogRef.current);
		// An untouched draft hands over the default it showed; Kilo's record of the
		// first prompt may still replace it, as it may a reset draft's.
		const promoted: AgentSelection = draft?.dirty
			? draft
			: initialDraftAgent
				? { agent: initialDraftAgent, dirty: true }
				: { agent: nextDefault, dirty: false };
		chatAgents.update((current) => ({
			...current,
			[id]: promoted,
		}));
	};

	return {
		agent,
		getAgent,
		setAgent,
		resetAgent,
		resetDraftAgent,
		hydrateThreadAgent,
		promoteDraftAgent,
	};
}
