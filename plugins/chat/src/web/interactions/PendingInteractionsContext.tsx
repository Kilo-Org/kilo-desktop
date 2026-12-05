import { createContext, use, useContext, type ReactNode } from "react";

import { useStableValue } from "@kilo-desktop/ui/hooks/use-stable";

import { useChatSessionId, useSessionTree } from "../runtime/store/chat-session";
import { useChatStore } from "../runtime/store/hooks";
import {
	collectPendingInteractions,
	EMPTY_PENDING_INTERACTIONS,
	resolveToolCallStatus,
	samePendingInteractions,
	type PendingInteractions,
} from "./pending-interactions";
import { useVisiblePermissionRequests } from "./visible-permissions";

const ScopedPendingInteractionsContext = createContext<PendingInteractions | null>(null);
const FamilyPendingInteractionsContext = createContext<PendingInteractions | null>(null);

/**
 * The window's store holds the chat's family by its root session (the chat
 * the pane shows; for a subagent's scope, the chat that ran it), so a prompt
 * a child raises knows which subagent it came from.
 */
function useSessionFamilyInteractions(scopeSessionId?: string): PendingInteractions {
	const store = useChatStore();
	const sessionId = useChatSessionId() ?? scopeSessionId;
	const rootSessionId = sessionId && store ? store.rootOf(sessionId) : sessionId;
	const tree = useSessionTree(rootSessionId);
	const collected = collectPendingInteractions({ tree, scopeSessionId });
	// Auto-approve answers subagent requests too, so the whole family is filtered.
	const visiblePermissions = useVisiblePermissionRequests(collected.permissions);
	const value =
		visiblePermissions === collected.permissions
			? collected
			: { ...collected, permissions: visiblePermissions };
	return useStableValue(value, samePendingInteractions);
}

/**
 * The chat family's prompts, read once for the whole transcript. Every
 * message and activity group asks for them; reading the session tree in each
 * would re-render every message on every streamed token, as the tree changes
 * with every event. The value only changes when a prompt does.
 */
export function PendingInteractionsProvider({ children }: { children: ReactNode }) {
	const value = useSessionFamilyInteractions();
	return (
		<FamilyPendingInteractionsContext.Provider value={value}>
			{children}
		</FamilyPendingInteractionsContext.Provider>
	);
}

/**
 * Pins prompts to one subagent's subtree, read from the window's store
 * (the subagent's chat family, by its root session).
 */
export function PendingInteractionsScope({
	sessionId,
	children,
}: {
	sessionId: string;
	children: ReactNode;
}) {
	const value = useSessionFamilyInteractions(sessionId);
	return (
		<ScopedPendingInteractionsContext.Provider value={value}>
			{children}
		</ScopedPendingInteractionsContext.Provider>
	);
}

/** Prompts for the enclosing scope: a subagent pane's subtree, else the whole chat family. */
export function usePendingInteractions(): PendingInteractions {
	const scoped = useContext(ScopedPendingInteractionsContext);
	const family = useContext(FamilyPendingInteractionsContext);
	return scoped ?? family ?? EMPTY_PENDING_INTERACTIONS;
}

/**
 * Resolves a tool call's status against visible prompts without subscribing
 * completed/running tool calls to `PendingInteractionsContext`.
 */
export function useResolvedToolCallStatus<T extends { readonly type: string } | undefined>(
	status: T,
	toolCallId: string | undefined,
): T | { readonly type: "running" } {
	if (status?.type !== "requires-action") return status;
	const scoped = use(ScopedPendingInteractionsContext);
	const interactions = scoped ?? use(FamilyPendingInteractionsContext);
	return resolveToolCallStatus(status, toolCallId, interactions);
}
