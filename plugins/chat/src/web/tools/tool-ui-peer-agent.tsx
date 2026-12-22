import { memo } from "react";

import { useDomainObject, useDomainObjectState } from "@kilo-desktop/kernel/web";
import { Panes, type PanesState } from "@kilo-desktop/plugin-work-sessions/contracts";
import { cn } from "@kilo-desktop/ui/lib/utils";

import {
	readOpenAgentArgs,
	readPeerAgentResult,
	readStartAgentArgs,
	START_AGENT_TOOL_NAME,
} from "../../contracts";
import { useResolvedToolCallStatus } from "../interactions/PendingInteractionsContext";
import type { ToolCallComponent } from "./tool-call";
import { VerbObjectLabel } from "./tool-ui-activity-row";
import { isCancelledToolStatus, isTerminalToolError, ToolStatusIcon } from "./tool-ui-shared";

const PeerAgentToolUIImpl: ToolCallComponent = ({
	toolCallId,
	toolName,
	args,
	result,
	status,
	isError,
}) => {
	const effectiveStatus = useResolvedToolCallStatus(status, toolCallId);
	const panes = useDomainObject(Panes);
	const parsedResult = readPeerAgentResult(result);
	const paneExists = useDomainObjectState(Panes, (state: PanesState) => {
		if (!parsedResult) return false;
		const sessionPanes = state.byWorkSession[parsedResult.workSessionId]?.panes;
		return Boolean(sessionPanes?.some((pane) => pane.id === parsedResult.paneId));
	});

	const isStart = toolName === START_AGENT_TOOL_NAME;
	const argTitle = isStart ? readStartAgentArgs(args)?.title : readOpenAgentArgs(args)?.title;
	const label = parsedResult?.title ?? argTitle;
	const isCancelled = isCancelledToolStatus(effectiveStatus);
	const hasError = isTerminalToolError({ status: effectiveStatus, isError });
	const displayStatus =
		hasError && effectiveStatus?.type === "complete"
			? ({ type: "incomplete", reason: "error" } as const)
			: effectiveStatus;

	const liveVerb = isStart ? "Starting agent tab" : "Opening agent tab";
	const doneVerb = isCancelled
		? isStart
			? "Cancelled starting agent tab"
			: "Cancelled opening agent tab"
		: hasError
			? isStart
				? "Failed to start agent tab"
				: "Failed to open agent tab"
			: isStart
				? "Started agent tab"
				: "Opened agent tab";

	const canFocus = paneExists && !hasError && !isCancelled && effectiveStatus?.type === "complete";

	const focusPane = () => {
		if (!panes || !parsedResult) return;
		void panes.methods
			.activate({ workSessionId: parsedResult.workSessionId, paneId: parsedResult.paneId })
			.catch(() => undefined);
	};

	return (
		<div
			className="text-muted-foreground flex items-center gap-2 py-0.5 text-sm"
			data-qa-id="peer-agent-tool-row"
		>
			<ToolStatusIcon status={displayStatus} />
			<VerbObjectLabel
				liveVerb={liveVerb}
				doneVerb={doneVerb}
				object={label}
				status={displayStatus}
			/>
			{canFocus ? (
				<button
					type="button"
					onClick={focusPane}
					data-qa-id="peer-agent-focus"
					className={cn(
						"text-foreground/75 hover:text-foreground shrink-0 text-xs underline underline-offset-2 transition-colors",
					)}
				>
					Focus tab
				</button>
			) : null}
		</div>
	);
};

export const PeerAgentToolUI = memo(PeerAgentToolUIImpl);
PeerAgentToolUI.displayName = "PeerAgentToolUI";
