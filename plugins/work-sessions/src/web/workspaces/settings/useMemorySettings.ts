import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { useDomainObject } from "@kilo-desktop/kernel/web";

import { WorkspaceConfig, type MemorySettings } from "../../../contracts";
import { scopeId, scopeKey, type SettingsScope } from "./settings-scope";

type Changes = { memoryModel?: string | null; commitPrompt?: string | null };

/** The memory model and commit message prompt of a workspace or Global Defaults. */
export function useMemorySettings(scope: SettingsScope) {
	const config = useDomainObject(WorkspaceConfig);
	const queryClient = useQueryClient();
	const workspaceId = scopeId(scope);
	const queryKey = ["kilo.work-sessions", "memory-settings", ...scopeKey(scope)];
	const read = useQuery({
		queryKey,
		enabled: Boolean(config),
		retry: false,
		queryFn: () => config!.methods.memorySettings({ workspaceId }),
	});
	const save = useMutation({
		mutationFn: (changes: Changes) =>
			config!.methods.setMemorySettings({ workspaceId, ...changes }),
		onSuccess: (next: MemorySettings) => queryClient.setQueryData(queryKey, next),
	});
	return {
		settings: read.data ?? null,
		error: save.error ? save.error.message || "Could not save." : null,
		save: (changes: Changes) =>
			config ? save.mutateAsync(changes).catch(() => undefined) : undefined,
	};
}
