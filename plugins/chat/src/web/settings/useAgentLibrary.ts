import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import type { Agent } from "@kilocode/sdk/v2/client";

import { useDomainObject, useDomainObjectState } from "@kilo-desktop/kernel/web";
import { KiloAgentSettings, KiloServer } from "@kilo-desktop/plugin-core/contracts";

import { directoryClient } from "../runtime/kilo-client";
import { permissionFor, type AgentAccess } from "./agent-access";
import { groupAgentLibrary, type LibraryAgent } from "./agent-library";

/** What an agent saved from the Agents page holds (`agent/<name>.md` in the Kilo config folder). */
export interface AgentDraft {
	readonly name: string;
	readonly description: string;
	readonly prompt: string;
	readonly mode: Agent["mode"];
	readonly model: string | null;
	readonly color: string | null;
	readonly access: AgentAccess;
	readonly paths: readonly string[];
}

/** What `updateAgent` can change on one of my agents. */
export type AgentChanges = Parameters<
	NonNullable<
		ReturnType<typeof useDomainObject<typeof KiloAgentSettings>>
	>["methods"]["updateAgent"]
>[0]["changes"];

/** What Kilo lists now, and every agent it has listed while the page was open. */
interface AgentsRead {
	readonly listed: Agent[];
	readonly known: ReadonlyMap<string, Agent>;
}

export const AGENT_LIBRARY_KEY = ["kilo.chat", "agent-library"] as const;
const LIBRARY_KEY = AGENT_LIBRARY_KEY;
/** kilo.chat's composer agent picker (`useKiloAgentCatalog`), refreshed after any change here. */
const PICKER_KEY = ["kilo.chat", "app.agents"] as const;
const selectStatus = (state: { status: string }) => state.status;
const selectDisabled = (state: { disabled: readonly string[] }) => state.disabled;

/** What Kilo's agent builder saves for a draft (without where). */
const builderFields = (draft: AgentDraft) => ({
	path_id: draft.name,
	body_id: draft.name,
	description: draft.description,
	mode: draft.mode,
	prompt: draft.prompt,
	permission: permissionFor(draft.access, draft.paths),
	...(draft.model ? { model: draft.model } : {}),
	...(draft.color ? { color: draft.color } : {}),
});

const failure = (error: unknown, fallback: string) =>
	new Error(error instanceof Error && error.message ? error.message : fallback);

/**
 * The agents in Kilo (read from the server in the global directory) grouped
 * for the Agents settings page, and the changes it makes: personal agents
 * are written to and removed from the user's Kilo config folder through
 * Kilo's agent builder (so the Kilo CLI and VS Code see them too); built-in
 * agents are turned off in the app only, through kilo.core.
 */
export function useAgentLibrary() {
	const server = useDomainObject(KiloServer);
	const settings = useDomainObject(KiloAgentSettings);
	const status = useDomainObjectState(KiloServer, selectStatus);
	const disabled = useDomainObjectState(KiloAgentSettings, selectDisabled) ?? [];
	const queryClient = useQueryClient();
	const client = async () => {
		if (!server) throw new Error("Kilo isn't available.");
		const connection = await server.methods.connect(undefined);
		return directoryClient(connection, connection.globalDirectory);
	};
	const agents = useQuery({
		queryKey: LIBRARY_KEY,
		enabled: Boolean(server),
		queryFn: async ({ client: cache, queryKey }) => {
			const { data } = await (await client()).app.agents({}, { throwOnError: true });
			const listed = data as Agent[];
			// Keep every agent Kilo has listed, to show ones it leaves out for now as they were.
			const previous = cache.getQueryData<AgentsRead>(queryKey);
			const known = new Map(previous?.known);
			for (const agent of listed) known.set(agent.name, agent);
			return { listed, known };
		},
	});
	// Turning an agent off or on restarts Kilo; read the list again once it is back.
	useEffect(() => {
		if (status === "ready") void queryClient.invalidateQueries({ queryKey: LIBRARY_KEY });
	}, [status, queryClient]);
	// Agents turned back on; each counts until Kilo lists it again.
	const [requestedOn, setRequestedOn] = useState<ReadonlySet<string>>(() => new Set());
	const listedNames = new Set((agents.data?.listed ?? []).map((agent) => agent.name));
	const enabling = new Set([...requestedOn].filter((name) => !listedNames.has(name)));
	const refresh = async () => {
		await Promise.all([
			queryClient.invalidateQueries({ queryKey: LIBRARY_KEY }),
			queryClient.invalidateQueries({ queryKey: PICKER_KEY }),
		]);
	};

	return {
		library: agents.data
			? groupAgentLibrary(agents.data.listed, disabled, { known: agents.data.known, enabling })
			: null,
		takenNames: [...(agents.data?.listed ?? []).map((agent) => agent.name), ...disabled],
		isPending: agents.isPending,
		error: agents.error,
		save: async (draft: AgentDraft) => {
			try {
				const kilo = await client();
				await kilo.agentBuilder.save(
					{ ...builderFields(draft), scope: "global" },
					{ throwOnError: true },
				);
			} catch (error) {
				throw failure(error, "Could not save the agent.");
			}
			await refresh();
		},
		/** The picker shows a simplified access preset, not the rules to save in a repo. */
		shareExisting: async (agents: readonly LibraryAgent[], folder: string) => {
			if (!server) throw new Error("Kilo isn't available.");
			const connection = await server.methods.connect(undefined);
			const global = directoryClient(connection, connection.globalDirectory);
			const { data } = await global.config.get({}, { throwOnError: true });
			const project = directoryClient(connection, folder);
			const copies = agents.map((agent) => {
				const source = data.agent?.[agent.name];
				if (!source || (source.tools && Object.keys(source.tools).length)) {
					throw new Error(
						`Can't safely copy permissions for ${agent.displayName}. Add it without sharing instead.`,
					);
				}
				const permission = source.permission;
				const steps = source.steps ?? source.maxSteps;
				return {
					path_id: agent.name,
					body_id: agent.name,
					scope: "project" as const,
					description: agent.description ?? "",
					prompt: agent.prompt ?? "",
					mode: agent.mode,
					...(agent.model ? { model: agent.model } : {}),
					...(agent.color ? { color: agent.color } : {}),
					...(steps !== undefined ? { steps } : {}),
					...(permission
						? { permission: typeof permission === "string" ? { "*": permission } : permission }
						: {}),
				};
			});
			await Promise.all(
				copies.map((copy) => project.agentBuilder.save(copy, { throwOnError: true })),
			);
		},
		/** Saves a copy into a workspace folder's repo (`.kilo/agent/`), for its team. */
		shareTo: async (draft: AgentDraft, folder: string) => {
			if (!server) throw new Error("Kilo isn't available.");
			const connection = await server.methods.connect(undefined);
			try {
				await directoryClient(connection, folder).agentBuilder.save(
					{ ...builderFields(draft), scope: "project" },
					{ throwOnError: true },
				);
			} catch (error) {
				throw failure(error, "Could not share the agent.");
			}
		},
		remove: async (name: string) => {
			try {
				await (
					await client()
				).kilocode.removeAgent({ name, scope: "global" }, { throwOnError: true });
			} catch (error) {
				throw failure(error, "Could not delete the agent.");
			}
			await refresh();
		},
		/** Changes fields of one of my agents, in its file. */
		update: async (name: string, changes: AgentChanges) => {
			if (!settings) throw new Error("Agents can't be changed here.");
			await settings.methods.updateAgent({ name, changes });
			await refresh();
		},
		setDisabled: async (name: string, off: boolean) => {
			if (!settings) throw new Error("Agents can't be turned off here.");
			if (!off) setRequestedOn((current) => new Set(current).add(name));
			await settings.methods.setDisabled({ name, disabled: off });
			await refresh();
		},
	};
}
