import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { KernelDialogs } from "@kilo-desktop/kernel";
import { useDomainObject } from "@kilo-desktop/kernel/web";

import { WorkspaceConfig, type InstructionFile } from "../../../contracts";
import { scopeId, scopeKey, updateScopedSettings, type SettingsScope } from "./settings-scope";

const errorMessage = (reason: unknown, fallback: string) =>
	reason instanceof Error && reason.message ? reason.message : fallback;

/**
 * The instruction files agents read in a workspace, re-read when the
 * workspace changes. Null while loading. Adding and removing edit the
 * workspace kilo.json's `instructions`; the list they return replaces the
 * cached one.
 */
export function useInstructionFiles(scope: SettingsScope) {
	const workspaceId = scopeId(scope);
	const config = useDomainObject(WorkspaceConfig);
	const dialogs = useDomainObject(KernelDialogs);
	const queryClient = useQueryClient();
	const queryKey = ["kilo.work-sessions", "instruction-files", ...scopeKey(scope)];
	const files = useQuery({
		queryKey,
		enabled: Boolean(config),
		retry: false,
		queryFn: async () => (await config!.methods.instructionFiles({ workspaceId })).files,
	});
	const change = useMutation({
		mutationFn: (request: () => Promise<{ files: InstructionFile[] }>) => request(),
		onSuccess: (result) => updateScopedSettings(queryClient, queryKey, result.files),
	});
	const run = (request: () => Promise<{ files: InstructionFile[] }>) =>
		change.mutateAsync(request).catch(() => undefined);
	const primaryFolder =
		scope.kind === "workspace"
			? scope.workspace.folders.find((folder) => folder.isPrimary)?.path
			: undefined;

	return {
		files: files.data ?? (files.error ? [] : null),
		error: change.error
			? errorMessage(change.error, "Could not save.")
			: files.error
				? errorMessage(files.error, "Could not read instruction files.")
				: null,
		canAdd: Boolean(config && dialogs),
		addFiles: async () => {
			if (!config || !dialogs) return;
			const picked = await dialogs.methods.open({
				title: "Add instruction files",
				directory: false,
				multiple: true,
				...(primaryFolder ? { defaultPath: primaryFolder } : {}),
				filters: [{ name: "Instructions", extensions: ["md", "mdc", "txt"] }],
			});
			if (picked.paths.length === 0) return;
			await run(() => config.methods.addInstructionFiles({ workspaceId, paths: picked.paths }));
		},
		removeFile: (entry: string) => {
			if (!config) return;
			void run(() => config.methods.removeInstructionFile({ workspaceId, entry }));
		},
	};
}
