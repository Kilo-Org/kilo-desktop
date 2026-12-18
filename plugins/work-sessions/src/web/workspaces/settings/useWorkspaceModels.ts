import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { useDomainObject } from "@kilo-desktop/kernel/web";

import { WorkspaceConfig, type Workspace, type WorkspaceModels } from "../../../contracts";

type ModelChanges = { model?: string | null; smallModel?: string | null; effort?: string | null };

const message = (reason: unknown, fallback: string) =>
	reason instanceof Error && reason.message ? reason.message : fallback;

/**
 * The workspace's models next to the global ones, re-read when the workspace
 * changes. Null while loading. Changes save straight to the workspace's
 * kilo.json; what it holds afterwards replaces the cached models.
 */
export function useWorkspaceModels(workspace: Workspace) {
	const config = useDomainObject(WorkspaceConfig);
	const queryClient = useQueryClient();
	const queryKey = ["kilo.work-sessions", "workspace-models", workspace.id];
	const models = useQuery({
		queryKey,
		enabled: Boolean(config),
		retry: false,
		queryFn: () => config!.methods.models({ workspaceId: workspace.id }),
	});
	const save = useMutation({
		mutationFn: (changes: ModelChanges) =>
			config!.methods.setModels({ workspaceId: workspace.id, ...changes }),
		onSuccess: (next: WorkspaceModels) => queryClient.setQueryData(queryKey, next),
	});

	return {
		models: models.data ?? null,
		error: save.error
			? message(save.error, "Could not save.")
			: models.error
				? message(models.error, "Could not read models.")
				: null,
		save: async (changes: ModelChanges) => {
			if (!config) return;
			await save.mutateAsync(changes).catch(() => undefined);
		},
	};
}
