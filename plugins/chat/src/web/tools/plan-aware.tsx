import { PlanCard } from "../plan/PlanCard";
import { getPlanProjectionForMessage } from "../plan/plan-projection";
import { usePlanThreadProjection } from "../plan/use-plan-thread-projection";
import { useToolStepId } from "./kilo-tool";
import type { ToolCallComponent, ToolCallView } from "./tool-call";

const useMessagePlanProjection = () => {
	const stepId = useToolStepId();
	const projection = usePlanThreadProjection();
	return stepId ? getPlanProjectionForMessage(projection, stepId) : undefined;
};

/**
 * Wraps the edit and write renderers (origin's `PlanAwareToolUI`): the call
 * a plan revision is anchored on shows as the plan card, the plan's other
 * calls show nothing, and every other call renders as itself.
 */
export function PlanAware(Component: ToolCallComponent): ToolCallComponent {
	const Wrapped: ToolCallComponent = (props: ToolCallView) => {
		const projection = useMessagePlanProjection();
		if (projection?.hiddenCallIds.has(props.toolCallId)) {
			return projection.anchorCallId === props.toolCallId ? (
				<PlanCard projection={projection} />
			) : null;
		}
		return <Component {...props} />;
	};
	Wrapped.displayName = `PlanAware(${Component.displayName || Component.name || "Tool"})`;
	return Wrapped;
}

/** `plan_exit`: the plan card when the call anchors its revision, otherwise nothing. */
export const PlanExitTool: ToolCallComponent = (props) => {
	const projection = useMessagePlanProjection();
	if (projection?.anchorCallId !== props.toolCallId) return null;
	return <PlanCard projection={projection} />;
};
PlanExitTool.displayName = "PlanExitTool";
