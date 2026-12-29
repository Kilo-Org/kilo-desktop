import { useDomainObjectState } from "@kilo-desktop/kernel/web";
import { modelKey, ModelPreferences, Models } from "@kilo-desktop/plugin-core/contracts";
import { WorkSessions, type WorkSessionsState } from "@kilo-desktop/plugin-work-sessions/contracts";

import {
	readStartAgentArgs,
	type PermissionDetailProps,
	type PermissionRendererImplementation,
	type ResolvedAgentModel,
	type StartAgentArgsPreview,
} from "../../contracts";
import { modelChoices, resolveAgentModel, type ModelChoices } from "../../shared/agent-models";
import { DetailRow } from "./permission-detail-row";

function previewModel(
	choices: ModelChoices | undefined,
	parsed: StartAgentArgsPreview,
): { readonly modelLabel?: string; readonly effortLabel?: string } {
	let resolved: ResolvedAgentModel | undefined;
	try {
		resolved = resolveAgentModel(choices, {
			model: parsed.model,
			provider: parsed.provider,
			variant: parsed.variant,
			agent: parsed.agent,
		});
	} catch {
		resolved = undefined;
	}
	if (resolved) {
		const key = modelKey(resolved);
		return {
			modelLabel: resolved.name ? `${resolved.name} (${key})` : key,
			...(resolved.variant ? { effortLabel: resolved.variant } : {}),
		};
	}
	const rawModel =
		parsed.provider && parsed.model
			? `${parsed.provider}/${parsed.model}`
			: (parsed.model ?? parsed.provider);
	return {
		...(rawModel ? { modelLabel: rawModel } : {}),
		...(parsed.variant ? { effortLabel: parsed.variant } : {}),
	};
}

/** Shows what a `kilo.chat/start_agent` permission request will open and send before the user approves. */
export function StartAgentPermissionDetail({ request }: PermissionDetailProps) {
	const models = useDomainObjectState(Models, (state) => state);
	const preferences = useDomainObjectState(ModelPreferences, (state) => state);
	const parsed = readStartAgentArgs(request.args);
	const targetId = parsed?.workSessionId;
	const targetTitle = useDomainObjectState(
		WorkSessions,
		(state: WorkSessionsState) => state.workSessions.find(({ id }) => id === targetId)?.title,
	);
	if (!parsed) return null;
	const placementLabel = parsed.placement === "tab" ? "Tab in active group" : "New tab group";
	const { modelLabel, effortLabel } = previewModel(modelChoices(models, preferences), parsed);
	return (
		<div className="grid min-w-0 gap-2" data-qa-id="start-agent-permission-detail">
			<div className="border-input dark:bg-input/20 grid min-w-0 gap-1.5 rounded-lg border bg-transparent px-3 py-2.5">
				{targetId ? <DetailRow label="Session">{targetTitle ?? targetId}</DetailRow> : null}
				<DetailRow label="Placement">{placementLabel}</DetailRow>
				{parsed.agent ? <DetailRow label="Mode">{parsed.agent}</DetailRow> : null}
				{modelLabel ? <DetailRow label="Model">{modelLabel}</DetailRow> : null}
				{effortLabel ? <DetailRow label="Effort">{effortLabel}</DetailRow> : null}
				{parsed.activate ? <DetailRow label="Focus">Switch to new tab</DetailRow> : null}
				{parsed.prompt ? (
					<div className="grid min-w-0 gap-1 pt-1">
						<span className="text-muted-foreground text-xs font-medium">Initial prompt</span>
						<p className="max-h-40 overflow-y-auto text-sm break-words whitespace-pre-wrap">
							{parsed.prompt}
						</p>
					</div>
				) : null}
			</div>
		</div>
	);
}

export const startAgentPermissionRenderer: PermissionRendererImplementation = {
	permissionTitle: (request) => {
		const parsed = readStartAgentArgs(request.args);
		return parsed?.title ? `start agent tab “${parsed.title}”` : "start a new agent tab";
	},
	PermissionDetail: StartAgentPermissionDetail,
	showPatterns: () => false,
	allowAlways: () => false,
};
