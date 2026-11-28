import { createContext, memo, useContext, useEffect, useState, type CSSProperties } from "react";

import { CollapsibleContent, CollapsibleTrigger } from "@kilo-desktop/ui/components/collapsible";
import { Trace, TraceCollapsible } from "@kilo-desktop/ui/components/trace";
import { cn } from "@kilo-desktop/ui/lib/utils";

import { ToolCall } from "../thread/tool-call-row";
import { useParts, useTurnScope } from "../thread/transcript-hooks";
import type { DelegationGroupRow } from "../timeline/timeline-rows";
import { useDelegationRevealNonce } from "../subagents/delegation-reveal-store";
import { useSubagentActivity } from "../subagents/SubagentActivityContext";
import {
	delegationStatus,
	isActiveSubagentStatus,
	type SubagentDisplayStatus,
} from "../subagents/subagent-state";
import {
	ACTIVITY_CONTENT_ANIMATION,
	ActivityDisclosureIcon,
	ActivityIconStack,
	ActivityLabel,
	SUBGROUP_ANIMATION_DURATION,
	activityPartOf,
	useDisclosure,
	useManualDisclosure,
} from "./activity-group";
import {
	getKindMeta,
	getSegmentStats,
	isDelegationTool,
	type ActivityPart,
} from "./tool-categories";
export const MAX_UNEXPANDED_DELEGATION_ROWS = 5;

type DelegationRowState = { toolCallId: string; status: SubagentDisplayStatus };

const NO_HIDDEN_ROWS: ReadonlySet<string> = new Set();

/**
 * Rows beyond the cap, keeping every running, waiting, or failed row visible
 * and filling the rest in delegation order. Hiding a single row would trade it
 * for a "+1 more" line of the same height, so small overflows show everything.
 */
export function hiddenDelegationRows(
	rows: readonly DelegationRowState[],
	max = MAX_UNEXPANDED_DELEGATION_ROWS,
): ReadonlySet<string> {
	if (rows.length <= max + 1) return NO_HIDDEN_ROWS;
	const pinned = rows.filter(
		(row) => isActiveSubagentStatus(row.status) || row.status === "failed",
	);
	const visible = new Set(pinned.map((row) => row.toolCallId));
	for (const row of rows) {
		if (visible.size >= max) break;
		visible.add(row.toolCallId);
	}
	const hidden = new Set(
		rows.filter((row) => !visible.has(row.toolCallId)).map((row) => row.toolCallId),
	);
	return hidden.size > 1 ? hidden : NO_HIDDEN_ROWS;
}

/** The group's delegation rows, in order. */
function delegationRows(
	parts: readonly (ActivityPart | undefined)[],
	activityByToolCallId: ReturnType<typeof useSubagentActivity>["activityByToolCallId"],
) {
	const rows: DelegationRowState[] = [];
	const indices: number[] = [];
	parts.forEach((part, index) => {
		if (part?.type !== "tool-call" || !part.toolName || !isDelegationTool(part.toolName)) return;
		const toolCallId = part.toolCallId ?? "";
		indices.push(index);
		rows.push({
			toolCallId,
			status: delegationStatus(
				activityByToolCallId.get(toolCallId)?.status,
				part.status as Parameters<typeof delegationStatus>[1],
			),
		});
	});
	return { rows, indices };
}

const HiddenDelegationRowsContext = createContext<ReadonlySet<string>>(NO_HIDDEN_ROWS);

/** Whether the enclosing delegation group has folded this row into "+N more". */
export const useIsDelegationRowHidden = (toolCallId: string): boolean =>
	useContext(HiddenDelegationRowsContext).has(toolCallId);

/**
 * A run of subagent delegations (a timeline `DelegationGroup` row), sealed off
 * from activity groups but styled as a subagent activity subgroup. It is open
 * exactly while one of its subagents is working or waiting, and settles
 * closed once they all finish; a manual toggle overrides both.
 */
export const DelegationGroup = memo(function DelegationGroup({ row }: { row: DelegationGroupRow }) {
	const { live } = useTurnScope();
	const stored = useParts(row.refs);
	const parts = stored.map((part) => activityPartOf(part, live));
	const { activityByToolCallId } = useSubagentActivity();
	const [toggled, setToggled] = useManualDisclosure(`delegation:${row.key}`);
	const [showAll, setShowAll] = useState(false);
	const { rows, indices } = delegationRows(parts, activityByToolCallId);
	const stats = getSegmentStats(parts as ActivityPart[], {
		kind: "subagent",
		indices,
		running: false,
		requiresAction: false,
	});
	const active = rows.some((entry) => isActiveSubagentStatus(entry.status));
	const meta = getKindMeta("subagent");
	const label = active ? meta.liveLabel(stats) : meta.doneLabel(stats);
	const rowIds = rows.map((entry) => entry.toolCallId);
	const hiddenRows = showAll ? NO_HIDDEN_ROWS : hiddenDelegationRows(rows);
	const automaticOpen = useDisclosure(row.key, active ? { start: 0, end: 0, expands: true } : null)
		.view.open;
	const revealNonce = useDelegationRevealNonce(rowIds);
	if (revealNonce !== null && !showAll) setShowAll(true);
	useEffect(() => {
		if (revealNonce === null) return;
		// Latch open: a settled group would otherwise fold again once the request clears.
		if (toggled !== true) setToggled(true);
	}, [revealNonce, setToggled, toggled]);
	const open = revealNonce !== null || (toggled ?? automaticOpen);

	return (
		<Trace data-slot="activity-group" className="gap-0">
			<TraceCollapsible
				open={open}
				onOpenChange={setToggled}
				data-slot="delegation-group"
				style={{ "--animation-duration": `${SUBGROUP_ANIMATION_DURATION}ms` } as CSSProperties}
			>
				<CollapsibleTrigger
					className="text-muted-foreground hover:text-foreground flex max-w-full items-center gap-2 py-1 text-sm transition-colors"
					data-qa-id="kilo-delegation-group-toggle"
				>
					<ActivityIconStack
						items={[
							{
								icon: meta.icon,
								label: meta.label,
								className: meta.circleClassName,
								colored: active || open,
								loading: active,
							},
						]}
					/>
					<span className="min-w-0 truncate font-medium">
						<ActivityLabel label={label} shimmer={active} />
					</span>
					<ActivityDisclosureIcon open={open} />
				</CollapsibleTrigger>
				<CollapsibleContent
					className={cn(ACTIVITY_CONTENT_ANIMATION, "duration-(--animation-duration)")}
				>
					<div
						role="list"
						aria-label={label}
						className="border-border-subtle mt-0.5 mb-1 ml-[12.5px] flex flex-col border-l pl-3"
					>
						<HiddenDelegationRowsContext.Provider value={hiddenRows}>
							{stored.map((part, index) =>
								part?.type === "tool" ? (
									<ToolCall key={part.id} tool={part} stepId={row.refs[index]!.messageID} />
								) : null,
							)}
						</HiddenDelegationRowsContext.Provider>
						{hiddenRows.size > 0 ? (
							<button
								type="button"
								className="text-muted-foreground hover:text-foreground self-start py-0.5 text-sm transition-colors"
								onClick={() => setShowAll(true)}
								data-qa-id="kilo-delegation-group-more"
							>
								+{hiddenRows.size} more
							</button>
						) : null}
					</div>
				</CollapsibleContent>
			</TraceCollapsible>
		</Trace>
	);
});
