import { useAui, useAuiState } from "@assistant-ui/react";
import { TriangleAlertIcon } from "lucide-react";
import type { FC } from "react";

import { Button } from "@kilo-desktop/ui/components/button";

import { IMPLEMENTING_AGENT } from "../plan/use-approve-plan";
import { findCatalogAgent } from "../selection/agent-catalog";
import { useOptionalChatAgentSelection } from "../selection/ChatAgentSelectionContext";
import {
	isChatOnlyModel,
	useOptionalChatModelSelection,
} from "../selection/ChatModelSelectionContext";
import { ASK_AGENT, askTurnNeedsCode, turnChangedFiles, turnTriedToAct } from "./ask-mode";
import { turnMetadata } from "./turn-metadata";

/**
 * Small models read Ask's blocked command as a success and answer "already
 * done", so this says it was blocked, and points back to the request.
 */
const MAKE_THE_CHANGES =
	"You're now in Code mode and can change files. Ask mode blocked the changes, so my last request hasn't been done yet, even if it looked like it was. Go back to that request and do it now with your tools.";

/**
 * Whether the chat's last, settled reply is an Ask turn that needed to change
 * files. A claim may describe an earlier turn's changes ("what did you
 * change?"), so after such a turn it counts only if this one tried to act.
 */
function useAskTurnNeedsCode(): boolean {
	const metadata = useAuiState((s) => s.message.metadata);
	const { agent, model } = turnMetadata(metadata);
	const isAskTurn = agent === ASK_AGENT;
	const modelSource = useOptionalChatModelSelection()?.modelSource;
	const modelPending =
		modelSource?.pending === true && model?.providerID === modelSource.providerId;
	const needsCode = useAuiState((s) => {
		if (!isAskTurn) return false;
		const reason = askTurnNeedsCode(s.message.parts, s.message.status);
		if (reason !== "claim" || turnTriedToAct(s.message.parts)) return reason !== null;
		return !s.thread.messages
			.slice(0, s.message.index)
			.some(
				(message) =>
					message.role === "assistant" &&
					turnChangedFiles(message.content, turnMetadata(message.metadata).agent),
			);
	});
	// A chat-only model can't change files in Code either; it has its own note.
	return needsCode && !modelPending && !isChatOnlyModel(modelSource, model);
}

/**
 * Offers to carry on in Code when an Ask reply needed to change files: Ask is
 * read-only, and the agent can suggest switching but can't do it. Render it
 * only for the chat's last reply, once settled, so nothing here runs per token.
 */
export const AskModeNote: FC = () => {
	const aui = useAui();
	const selection = useOptionalChatAgentSelection();
	const needsCode = useAskTurnNeedsCode();
	// Subagent and plan panes have no composer to switch.
	if (!selection || !needsCode) return null;

	const switchToCode = () => {
		selection.setAgent(IMPLEMENTING_AGENT);
		aui.thread().append(MAKE_THE_CHANGES);
	};

	return (
		<div
			className="text-muted-foreground mt-2 flex flex-wrap items-center gap-x-3 gap-y-2 text-xs"
			data-qa-id="kilo-ask-mode-note"
		>
			<span className="flex items-center gap-1.5">
				<TriangleAlertIcon aria-hidden className="text-warning size-3.5 shrink-0" />
				Ask mode can&rsquo;t change files.
			</span>
			{findCatalogAgent(selection.catalog, IMPLEMENTING_AGENT) ? (
				<Button
					type="button"
					variant="outline"
					size="sm"
					onClick={switchToCode}
					data-qa-id="kilo-ask-mode-switch-to-code"
				>
					Switch to Code and continue
				</Button>
			) : null}
		</div>
	);
};
