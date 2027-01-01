import { createContext, use, useContext, type ReactNode } from "react";
import { useOpenCodePermissions, useOpenCodeQuestions } from "@assistant-ui/react-opencode";

import { useStableValue } from "@kilo-desktop/ui/hooks/use-stable";

import { useOptionalOpenCodeRuntimeExtras } from "../runtime/use-optional-opencode-runtime-extras";
import {
	collectPendingInteractions,
	EMPTY_PENDING_INTERACTIONS,
	resolveToolCallStatus,
	samePendingInteractions,
	type PendingInteractions,
} from "./pending-interactions";
import { useVisiblePermissionRequests } from "./visible-permissions";

const FamilyPendingInteractionsContext = createContext<PendingInteractions | null>(null);

function useSessionFamilyInteractions(): PendingInteractions {
	const state = useOptionalOpenCodeRuntimeExtras()?.state;
	const { pending: permissions } = useOpenCodePermissions();
	const questions = useOpenCodeQuestions();
	const collected = collectPendingInteractions({
		state,
		own: { permissions, questions },
	});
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
 * message and activity group asks for them; reading the runtime's extras in
 * each would re-render every message on every streamed token, as extras
 * change with the thread state. The value only changes when a prompt does.
 */
export function PendingInteractionsProvider({ children }: { children: ReactNode }) {
	const value = useSessionFamilyInteractions();
	return (
		<FamilyPendingInteractionsContext.Provider value={value}>
			{children}
		</FamilyPendingInteractionsContext.Provider>
	);
}

/** Prompts of the thread's whole chat family (in a subagent pane, the subagent and those below it). */
export function usePendingInteractions(): PendingInteractions {
	return useContext(FamilyPendingInteractionsContext) ?? EMPTY_PENDING_INTERACTIONS;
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
	return resolveToolCallStatus(status, toolCallId, use(FamilyPendingInteractionsContext));
}
