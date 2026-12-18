import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";

import { useDomainObject } from "@kilo-desktop/kernel/web";

import {
	WorkspaceConfig,
	type PermissionDecision,
	type PermissionRuleEntry,
	type PermissionRules,
	type Workspace,
} from "../../../contracts";

const message = (reason: unknown, fallback: string) =>
	reason instanceof Error && reason.message ? reason.message : fallback;

/**
 * The workspace's permission rules and decision log, re-read when the
 * workspace changes. Each decision logged while the page is open is added to
 * the cached log as it arrives (subscribing to the domain object is the
 * effect's one job).
 */
export function useWorkspacePermissions(workspace: Workspace) {
	const config = useDomainObject(WorkspaceConfig);
	const queryClient = useQueryClient();
	const workspaceId = workspace.id;
	const rulesKey = ["kilo.work-sessions", "permission-rules", workspaceId, workspace.updatedAt];
	const logKey = ["kilo.work-sessions", "permission-log", workspaceId];
	const rules = useQuery({
		queryKey: rulesKey,
		enabled: Boolean(config),
		retry: false,
		queryFn: () => config!.methods.permissionRules({ workspaceId }),
	});
	const log = useQuery({
		queryKey: logKey,
		enabled: Boolean(config),
		retry: false,
		queryFn: async () => (await config!.methods.permissionLog({ workspaceId })).entries,
	});
	useEffect(() => {
		if (!config) return;
		const stop = config.on("permission-logged", (event) => {
			if (event.workspaceId !== workspaceId) return;
			queryClient.setQueryData<PermissionDecision[]>(
				["kilo.work-sessions", "permission-log", workspaceId],
				(entries) => [event.entry, ...(entries ?? [])],
			);
		});
		return () => stop();
	}, [config, workspaceId, queryClient]);
	const changeRules = useMutation({
		mutationFn: (request: () => Promise<PermissionRules>) => request(),
		onSuccess: (next) => queryClient.setQueryData(rulesKey, next),
	});
	const save = (request: () => Promise<PermissionRules>) =>
		changeRules.mutateAsync(request).then(
			() => true,
			() => false,
		);
	const readError = rules.error ?? log.error;

	return {
		rules: rules.data ?? null,
		log: log.data ?? null,
		error: changeRules.error
			? message(changeRules.error, "Could not save.")
			: readError
				? message(readError, "Could not read permissions.")
				: null,
		addRule: (rule: PermissionRuleEntry) =>
			config ? save(() => config.methods.addPermissionRule({ workspaceId, rule })) : false,
		removeRule: (tool: string, pattern: string) =>
			config &&
			void save(() => config.methods.removePermissionRule({ workspaceId, tool, pattern })),
		clearLog: async () => {
			if (!config) return;
			await config.methods.clearPermissionLog({ workspaceId });
			queryClient.setQueryData(logKey, []);
		},
	};
}
