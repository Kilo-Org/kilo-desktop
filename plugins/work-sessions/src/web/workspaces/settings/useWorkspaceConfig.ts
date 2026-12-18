import { useQuery } from "@tanstack/react-query";

import { KernelOs } from "@kilo-desktop/kernel";
import { useDomainObject } from "@kilo-desktop/kernel/web";

import { WorkspaceConfig, type Workspace, type WorkspaceConfigSummary } from "../../../contracts";

/**
 * The workspace's own kilo.json and what it overrides, re-read whenever the
 * workspace changes (a new primary folder can mean a different file).
 * Null while loading.
 */
export function useWorkspaceConfig(workspace: Workspace) {
	const config = useDomainObject(WorkspaceConfig);
	const os = useDomainObject(KernelOs);
	const summary = useQuery({
		queryKey: ["kilo.work-sessions", "workspace-config", workspace.id, workspace.updatedAt],
		enabled: Boolean(config),
		retry: false,
		queryFn: async (): Promise<WorkspaceConfigSummary> => {
			try {
				return await config!.methods.summary({ workspaceId: workspace.id });
			} catch (reason) {
				const error = reason instanceof Error ? reason.message : "Could not read kilo.json.";
				return { file: null, overrides: [], error };
			}
		},
	});

	return {
		summary: summary.data ?? null,
		reveal: os ? (path: string) => void os.methods.showItemInFolder({ path }) : undefined,
	};
}
