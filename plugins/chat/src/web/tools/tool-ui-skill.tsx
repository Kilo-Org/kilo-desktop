import { SoloAwareLabelRow } from "./tool-ui-activity-row";
import { str, truncate } from "./tool-ui-shared";
import type { ToolCallComponent } from "./tool-call";

export const SkillActivity: ToolCallComponent = ({ args, status, toolCallId }) => {
	const id = str((args as Record<string, unknown> | undefined)?.id);
	const skill = id ? truncate(id) : undefined;

	return (
		<SoloAwareLabelRow
			kind="skill"
			liveVerb="Reading Skill"
			doneVerb="Read Skill"
			object={skill}
			status={status}
			toolCallId={toolCallId}
		/>
	);
};
SkillActivity.displayName = "SkillActivity";
