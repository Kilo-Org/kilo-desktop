import { useQuery, useQueryClient } from "@tanstack/react-query";

import { useDomainObject, useDomainObjectState } from "@kilo-desktop/kernel/web";
import { Navigation } from "@kilo-desktop/plugin-shell/contracts";

import {
	WORKSPACE_DIALOGS_KEY,
	WorkspaceConfig,
	Workspaces,
	type GlobalDefaultSetting,
	type WorkspacesState,
} from "../../contracts";

export const OVERRIDES_KEY = ["kilo.work-sessions", "global-overrides"] as const;
const selectWorkspaces = (state: WorkspacesState) => state.workspaces;

/** One workspace's own value for a Global Default. */
export interface Override {
	readonly workspaceId: string;
	readonly name: string;
	readonly color: string | undefined;
	readonly value: string;
}

/**
 * Which workspaces override each Global Default (their kilo.json sets their
 * own value), read fresh each time Global Defaults opens, and a way to open
 * one of those workspaces' settings on the page that holds the setting.
 */
export function useGlobalOverrides() {
	const config = useDomainObject(WorkspaceConfig);
	const navigation = useDomainObject(Navigation);
	const workspaces = useDomainObjectState(Workspaces, selectWorkspaces) ?? [];
	const queryClient = useQueryClient();
	const query = useQuery({
		queryKey: OVERRIDES_KEY,
		enabled: Boolean(config),
		retry: false,
		staleTime: 0,
		queryFn: () => config!.methods.globalOverrides({}),
	});
	const byId = new Map(workspaces.map((workspace) => [workspace.id, workspace]));
	const of = (...settings: GlobalDefaultSetting[]): Override[] => {
		const seen = new Map<string, Override>();
		for (const setting of settings) {
			for (const entry of query.data?.overrides[setting] ?? []) {
				const workspace = byId.get(entry.workspaceId);
				if (!workspace || seen.has(workspace.id)) continue;
				seen.set(workspace.id, {
					workspaceId: workspace.id,
					name: workspace.name,
					color: workspace.color,
					value: entry.value,
				});
			}
		}
		return [...seen.values()];
	};
	return {
		of,
		refresh: () => queryClient.invalidateQueries({ queryKey: OVERRIDES_KEY }),
		openWorkspace: navigation
			? async (workspaceId: string, page: string) => {
					await navigation.methods.goHome({});
					await navigation.methods.openDialog({
						dialog: WORKSPACE_DIALOGS_KEY,
						input: { mode: "edit", workspaceId, page },
					});
				}
			: undefined,
	};
}
