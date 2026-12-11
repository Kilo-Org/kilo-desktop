import { useDomainObjectState } from "@kilo-desktop/kernel/web";
import { Models, type ModelsState } from "@kilo-desktop/plugin-core/contracts";

import {
	readStartAgentArgs,
	type PermissionDetailProps,
	type PermissionRendererImplementation,
} from "../../contracts";

function DetailRow({ label, value }: { readonly label: string; readonly value: string }) {
	return (
		<div className="flex min-w-0 gap-2 text-sm">
			<span className="text-muted-foreground shrink-0">{label}</span>
			<span className="min-w-0 break-words">{value}</span>
		</div>
	);
}

function modelDisplayValue(
	models: ModelsState["models"] | undefined,
	model: string | undefined,
	provider: string | undefined,
): string | undefined {
	if (!model) return undefined;
	if (models) {
		const exact = models[model] ?? (provider ? models[`${provider}/${model}`] : undefined);
		if (exact) return exact.name;
		const byModelId = Object.values(models).find(
			(entry) =>
				entry.modelId.toLowerCase() === model.toLowerCase() &&
				(!provider || entry.aiProviderId.toLowerCase() === provider.toLowerCase()),
		);
		if (byModelId) return byModelId.name;
	}
	if (provider && !model.toLowerCase().startsWith(`${provider.toLowerCase()}/`)) {
		return `${provider}/${model}`;
	}
	return model;
}

/** Shows what a `kilo.chat/start_agent` permission request will open and send before the user approves. */
export function StartAgentPermissionDetail({ request }: PermissionDetailProps) {
	const models = useDomainObjectState(Models, (state: ModelsState) => state.models);
	const parsed = readStartAgentArgs(request.args);
	if (!parsed) return null;
	const placementLabel = parsed.placement === "tab" ? "Tab in active group" : "New tab group";
	const modelLabel = modelDisplayValue(models, parsed.model, parsed.provider);
	return (
		<div className="grid min-w-0 gap-2" data-qa-id="start-agent-permission-detail">
			<div className="border-input dark:bg-input/20 grid min-w-0 gap-1.5 rounded-lg border bg-transparent px-3 py-2.5">
				<DetailRow label="Placement" value={placementLabel} />
				{parsed.agent ? <DetailRow label="Mode" value={parsed.agent} /> : null}
				{modelLabel ? <DetailRow label="Model" value={modelLabel} /> : null}
				{!modelLabel && parsed.provider ? (
					<DetailRow label="Provider" value={parsed.provider} />
				) : null}
				{parsed.variant ? <DetailRow label="Effort" value={parsed.variant} /> : null}
				<div className="grid min-w-0 gap-1 pt-1">
					<span className="text-muted-foreground text-xs font-medium">Initial prompt</span>
					<p className="max-h-40 overflow-y-auto text-sm break-words whitespace-pre-wrap">
						{parsed.prompt}
					</p>
				</div>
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
};
