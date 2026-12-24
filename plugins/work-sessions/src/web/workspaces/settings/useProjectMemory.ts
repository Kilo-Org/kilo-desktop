import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { KernelOs } from "@kilo-desktop/kernel";
import { useDomainObject } from "@kilo-desktop/kernel/web";
import {
	KiloProjectMemory,
	type MemoryNote,
	type ProjectMemory,
} from "@kilo-desktop/plugin-core/contracts";

import type { Workspace } from "../../../contracts";

const message = (reason: unknown, fallback: string) =>
	reason instanceof Error && reason.message ? reason.message : fallback;

/**
 * Kilo's memory for a workspace (its primary folder), through kilo.core.
 * Null while loading, or when Kilo can't be reached. Each change returns
 * the memory as Kilo now has it.
 */
export function useProjectMemory(workspace: Workspace) {
	const memory = useDomainObject(KiloProjectMemory);
	const os = useDomainObject(KernelOs);
	const queryClient = useQueryClient();
	const directory =
		workspace.folders.find((folder) => folder.isPrimary)?.path ?? workspace.folders[0]?.path;
	const queryKey = ["kilo.work-sessions", "project-memory", directory];
	const read = useQuery({
		queryKey,
		enabled: Boolean(memory && directory),
		retry: false,
		queryFn: () => memory!.methods.read({ directory: directory! }),
	});
	const change = useMutation({
		mutationFn: (request: () => Promise<ProjectMemory>) => request(),
		onSuccess: (next) => queryClient.setQueryData(queryKey, next),
	});
	const run = (request: () => Promise<ProjectMemory>) =>
		change.mutateAsync(request).then(
			() => true,
			() => false,
		);

	return {
		memory: read.data ?? null,
		error: change.error
			? message(change.error, "Kilo couldn't change its memory.")
			: read.error
				? message(read.error, "Kilo's memory couldn't be read.")
				: null,
		busy: change.isPending,
		resetChange: change.reset,
		setEnabled: (enabled: boolean) =>
			memory && directory
				? run(() => memory.methods.setEnabled({ directory, enabled }))
				: Promise.resolve(false),
		save: (text: string, group: MemoryNote["group"], replaces?: string) =>
			memory && directory
				? run(() =>
						memory.methods.remember({
							directory,
							text,
							group,
							...(replaces ? { replaces } : {}),
						}),
					)
				: Promise.resolve(false),
		forget: (key: string) =>
			memory && directory
				? run(() => memory.methods.forget({ directory, key }))
				: Promise.resolve(false),
		reveal:
			os && read.data
				? () => void os.methods.showItemInFolder({ path: read.data.folder })
				: undefined,
	};
}
