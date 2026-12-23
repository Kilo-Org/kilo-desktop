import { memo } from "react";

import { useDomainObject, useDomainObjectState } from "@kilo-desktop/kernel/web";
import {
	readOpenWorkSessionArgs,
	readOpenWorkSessionResult,
	WorkSessions,
	WorkSessionsWindow,
	type WorkSessionsState,
} from "@kilo-desktop/plugin-work-sessions/contracts";

import { useResolvedToolCallStatus } from "../interactions/PendingInteractionsContext";
import type { ToolCallComponent } from "./tool-call";
import { VerbObjectLabel } from "./tool-ui-activity-row";
import { isCancelledToolStatus, isTerminalToolError, ToolStatusIcon } from "./tool-ui-shared";

/** An `open_work_session` call, with a way to the session while it exists. */
const OpenWorkSessionToolUIImpl: ToolCallComponent = ({
	toolCallId,
	args,
	result,
	status,
	isError,
}) => {
	const effectiveStatus = useResolvedToolCallStatus(status, toolCallId);
	const window = useDomainObject(WorkSessionsWindow);
	const opened = readOpenWorkSessionResult(result);
	const current = useDomainObjectState(WorkSessions, (state: WorkSessionsState) =>
		state.workSessions.find(({ id }) => id === opened?.workSessionId),
	);
	const cancelled = isCancelledToolStatus(effectiveStatus);
	const failed = isTerminalToolError({ status: effectiveStatus, isError });
	const displayStatus =
		failed && effectiveStatus?.type === "complete"
			? ({ type: "incomplete", reason: "error" } as const)
			: effectiveStatus;
	const doneVerb = cancelled
		? "Cancelled opening session"
		: failed
			? "Failed to open session"
			: "Opened session";

	return (
		<div
			className="text-muted-foreground flex items-center gap-2 py-0.5 text-sm"
			data-qa-id="open-work-session-tool-row"
		>
			<ToolStatusIcon status={displayStatus} />
			<VerbObjectLabel
				liveVerb="Opening session"
				doneVerb={doneVerb}
				object={current?.title ?? opened?.title ?? readOpenWorkSessionArgs(args).title}
				status={displayStatus}
			/>
			{current && window && !failed && !cancelled ? (
				<button
					type="button"
					onClick={() => {
						void window.methods
							.openWorkSession({ workSessionId: current.id })
							.catch(() => undefined);
					}}
					data-qa-id="open-work-session-show"
					className="text-foreground/75 hover:text-foreground shrink-0 text-xs underline underline-offset-2 transition-colors"
				>
					Open session
				</button>
			) : null}
		</div>
	);
};

export const OpenWorkSessionToolUI = memo(OpenWorkSessionToolUIImpl);
OpenWorkSessionToolUI.displayName = "OpenWorkSessionToolUI";
