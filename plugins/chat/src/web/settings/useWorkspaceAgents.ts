import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { Agent } from "@kilocode/sdk/v2/client";

import { useDomainObject } from "@kilo-desktop/kernel/web";
import { KiloServer } from "@kilo-desktop/plugin-core/contracts";
import { WorkspaceConfig, type Workspace } from "@kilo-desktop/plugin-work-sessions/contracts";

import { directoryClient } from "../runtime/kilo-client";
import { prettyAgentName, type LibraryAgent } from "./agent-library";
import { AGENT_LIBRARY_KEY, useAgentLibrary } from "./useAgentLibrary";

/** The CLI's own default agent, when no kilo.json names one. */
export const KILO_DEFAULT_AGENT = "code";

/** An agent the repo shares with its team (`.kilo/agent/` in the workspace's folder). */
export interface RepoAgent {
	readonly name: string;
	readonly displayName: string;
	readonly description: string | undefined;
	readonly mode: Agent["mode"];
	readonly color: string | undefined;
}

const message = (reason: unknown, fallback: string) =>
	reason instanceof Error && reason.message ? reason.message : fallback;

/**
 * One workspace's agents: the library (every workspace has those) with the
 * ones its kilo.json switches off, the repo's own agents (Kilo lists them in
 * the workspace's folder but not globally), and its default agent next to
 * Global Defaults'. Switching and the default are kilo.work-sessions' to
 * write; sharing copies a library agent into the repo.
 */
export function useWorkspaceAgents(workspace: Workspace) {
	const server = useDomainObject(KiloServer);
	const config = useDomainObject(WorkspaceConfig);
	const library = useAgentLibrary();
	const queryClient = useQueryClient();
	const folder =
		workspace.folders.find((entry) => entry.isPrimary)?.path ?? workspace.folders[0]?.path;
	const queryKey = ["kilo.chat", "workspace-agents", workspace.id, workspace.updatedAt];
	const read = useQuery({
		queryKey,
		enabled: Boolean(server && config && folder),
		retry: false,
		queryFn: async () => {
			const connection = await server!.methods.connect(undefined);
			const [listed, disabled, defaultAgent] = await Promise.all([
				directoryClient(connection, folder!)
					.app.agents({}, { throwOnError: true })
					.then(({ data }) => data as Agent[]),
				config!.methods.disabledAgents({ workspaceId: workspace.id }),
				config!.methods.defaultAgent({ workspaceId: workspace.id }),
			]);
			return { listed, disabled: disabled.names, defaultAgent };
		},
	});
	const refresh = () =>
		Promise.all([
			queryClient.invalidateQueries({ queryKey: ["kilo.chat", "workspace-agents"] }),
			queryClient.invalidateQueries({ queryKey: AGENT_LIBRARY_KEY }),
			queryClient.invalidateQueries({ queryKey: ["kilo.chat", "app.agents"] }),
		]);
	const change = useMutation({
		mutationFn: (work: () => Promise<unknown>) => work(),
		onSettled: refresh,
	});
	const run = (work: () => Promise<unknown>) =>
		change.mutateAsync(work).then(
			() => true,
			() => false,
		);

	const known = new Set(
		library.library
			? [...library.library.mine, ...library.library.organization, ...library.library.builtIn].map(
					(agent) => agent.name,
				)
			: [],
	);
	const repo: RepoAgent[] = (read.data?.listed ?? [])
		.filter((agent) => !agent.native && !agent.hidden && !known.has(agent.name))
		.map((agent) => ({
			name: agent.name,
			displayName: agent.displayName ?? prettyAgentName(agent.name),
			description: agent.description ?? undefined,
			mode: agent.mode,
			color: agent.color ?? undefined,
		}));
	const off = new Set(read.data?.disabled ?? []);
	const defaults = read.data?.defaultAgent ?? { own: null, inherited: null };
	const isOn = (agent: { name: string }) => !off.has(agent.name);

	return {
		ready: Boolean(read.data && library.library),
		error: change.error
			? message(change.error, "Could not save.")
			: read.error
				? message(read.error, "Could not read this workspace's agents.")
				: (library.error?.message ?? null),
		busy: change.isPending,
		mine: library.library?.mine ?? [],
		global: [
			...(library.library?.builtIn.filter((agent) => !agent.disabled) ?? []),
			...(library.library?.organization ?? []),
		] as LibraryAgent[],
		organization: library.library?.organization ?? [],
		repo,
		isOn,
		defaults,
		/** The agent new sessions start with here. */
		effectiveDefault: defaults.own ?? defaults.inherited ?? KILO_DEFAULT_AGENT,
		setEnabled: (name: string, enabled: boolean) =>
			run(() => config!.methods.setAgentEnabled({ workspaceId: workspace.id, name, enabled })),
		setDefault: (agent: string | null) =>
			run(() => config!.methods.setDefaultAgent({ workspaceId: workspace.id, agent })),
		/** Adds library agents here (switching each back on), sharing copies with the repo when asked. */
		add: (agents: readonly LibraryAgent[], share: boolean) =>
			run(async () => {
				await Promise.all(
					agents
						.filter((entry) => off.has(entry.name))
						.map((agent) =>
							config!.methods.setAgentEnabled({
								workspaceId: workspace.id,
								name: agent.name,
								enabled: true,
							}),
						),
				);
				if (share && folder) {
					await Promise.all(
						agents.map((agent) =>
							library.shareTo(
								{
									name: agent.name,
									description: agent.description ?? "",
									prompt: agent.prompt ?? "",
									mode: agent.mode,
									model: agent.model ?? null,
									color: agent.color ?? null,
									access: agent.access,
									paths: agent.paths,
								},
								folder,
							),
						),
					);
				}
			}),
	};
}
