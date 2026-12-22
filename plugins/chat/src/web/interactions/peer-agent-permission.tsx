import { useDomainObjectState } from "@kilo-desktop/kernel/web";
import { modelKey, Models } from "@kilo-desktop/plugin-core/contracts";

import {
	readStartAgentArgs,
	type PermissionDetailProps,
	type PermissionRendererImplementation,
	type ResolvedAgentModel,
	type StartAgentArgsPreview,
} from "../../contracts";
import { resolveAgentModel } from "../../shared/agent-models";

function DetailRow({ label, value }: { readonly label: string; readonly value: string }) {
	return (
		<div className="flex min-w-0 gap-2 text-sm">
			<span className="text-muted-foreground shrink-0">{label}</span>
			<span className="min-w-0 break-words">{value}</span>
		</div>
	);
}

function previewModel(
	modelsState: Parameters<typeof resolveAgentModel>[0],
	parsed: StartAgentArgsPreview,
): { readonly modelLabel?: string; readonly effortLabel?: string } {
	let resolved: ResolvedAgentModel | undefined;
	try {
		resolved = resolveAgentModel(modelsState, {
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
	const modelsState = useDomainObjectState(Models, (state) => state);
	const parsed = readStartAgentArgs(request.args);
	if (!parsed) return null;
	const placementLabel = parsed.placement === "tab" ? "Tab in active group" : "New tab group";
	const { modelLabel, effortLabel } = previewModel(modelsState, parsed);
	return (
		<div className="grid min-w-0 gap-2" data-qa-id="start-agent-permission-detail">
			<div className="border-input dark:bg-input/20 grid min-w-0 gap-1.5 rounded-lg border bg-transparent px-3 py-2.5">
				<DetailRow label="Placement" value={placementLabel} />
				{parsed.agent ? <DetailRow label="Mode" value={parsed.agent} /> : null}
				{modelLabel ? <DetailRow label="Model" value={modelLabel} /> : null}
				{effortLabel ? <DetailRow label="Effort" value={effortLabel} /> : null}
				{parsed.activate ? <DetailRow label="Focus" value="Switch to new tab" /> : null}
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
