import { memo } from "react";

import { useResolvedToolCallStatus } from "../interactions/PendingInteractionsContext";
import { McpAppToolCall } from "../mcp-apps/ElectronMcpAppRenderer";
import { isHostableMcpAppTool } from "../mcp-apps/mcp-app-registry";
import { ToolImageAttachments } from "../media/message-media";
import type { AssistantTool, PartRef } from "../timeline/timeline-parts";
import { ToolPartContext } from "../tools/kilo-tool";
import { toolCallProps } from "../tools/tool-call";
import { useToolRenderers } from "../tools/tool-renderers";
import { ToolCallSignInGate } from "../tools/tool-sign-in-card";
import { ToolCallFallback } from "../tools/tool-ui-inline";
import { useCallWaiting, usePart, useTurnScope } from "./transcript-hooks";

/**
 * One stored tool call as the transcript renders it: its
 * `kilo.chat/tool-renderer` chain, else its MCP App widget, else the
 * one-line fallback; behind the sign-in gate, with the images it returned
 * below it. The stored call is provided to its renderers (`useKiloTool`).
 */
export const ToolCall = memo(function ToolCall({
	tool,
	stepId,
}: {
	tool: AssistantTool;
	stepId: string;
}) {
	const { live } = useTurnScope();
	const waiting = useCallWaiting(tool.id, stepId);
	const renderers = useToolRenderers();
	const rawProps = toolCallProps(tool, { live, waiting });
	const resolvedStatus = useResolvedToolCallStatus(rawProps.status, rawProps.toolCallId);
	const props =
		resolvedStatus === rawProps.status ? rawProps : { ...rawProps, status: resolvedStatus };
	const Component =
		renderers.get(tool.name)?.Component ??
		(isHostableMcpAppTool(tool.name) ? McpAppToolCall : ToolCallFallback);
	return (
		<ToolPartContext.Provider value={{ tool, stepId }}>
			<ToolCallSignInGate
				toolCallId={props.toolCallId}
				toolName={props.toolName}
				result={props.result}
				isError={props.isError}
			>
				<Component {...props} />
			</ToolCallSignInGate>
			<ToolImageAttachments tool={tool} />
		</ToolPartContext.Provider>
	);
});

/** The tool call a timeline ref names, read from the store. */
export const ToolCallRef = memo(function ToolCallRef({ partRef }: { partRef: PartRef }) {
	const part = usePart(partRef);
	if (part?.type !== "tool") return null;
	return <ToolCall tool={part} stepId={partRef.messageID} />;
});
