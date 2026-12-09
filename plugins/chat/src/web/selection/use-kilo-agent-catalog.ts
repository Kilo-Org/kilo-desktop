import { keepPreviousData, useQuery } from "@tanstack/react-query";
import type { Agent } from "@kilocode/sdk/v2/client";

import type { ServerConnection as KiloGlobalConnection } from "@kilo-desktop/plugin-core/contracts";
import { directoryClient as createKiloDirectoryClient } from "../runtime/kilo-client";
import { buildAgentCatalog, type KiloAgentCatalog } from "./agent-catalog";
import { useKiloAccountKey } from "./kilo-account-key";

/**
 * Guarded agent-catalog fetch used as the query function: the agents and
 * `default_agent` Kilo resolves for `directory`, so a workspace's own agents
 * (`.kilo/agent`, its `kilo.json`) are listed. Exported so the "not connected
 * yet" guard can be tested directly without depending on react-query's
 * disabled-query semantics.
 */
export async function fetchAgentCatalogForConnection(
	connection: KiloGlobalConnection | undefined,
	directory: string | undefined,
): Promise<KiloAgentCatalog> {
	if (!connection) {
		throw new Error("Cannot fetch agents before Kilo is connected");
	}
	const client = createKiloDirectoryClient(connection, directory ?? connection.globalDirectory);
	// The default agent is a preference: an unreadable config still lists the agents.
	const [agents, defaultAgent] = await Promise.all([
		client.app.agents({}, { throwOnError: true }).then(({ data }) => data as Agent[]),
		client.config
			.get({}, { throwOnError: true })
			.then(({ data }) => data.default_agent)
			.catch(() => undefined),
	]);
	return buildAgentCatalog(agents, defaultAgent);
}

/**
 * The agents Kilo offers in `directory` (the chat's folder); the app's own
 * folder when the chat has none yet.
 */
export function useKiloAgentCatalog(
	connection: KiloGlobalConnection | undefined,
	directory: string | null | undefined,
	connectionUpdatedAt = 0,
) {
	const account = useKiloAccountKey();
	const resolvedDirectory = directory ?? connection?.globalDirectory;
	return useQuery({
		queryKey: [
			"kilo.chat",
			"app.agents",
			connection?.baseUrl,
			connection?.version,
			resolvedDirectory,
			connectionUpdatedAt,
			account,
		],
		queryFn: () => fetchAgentCatalogForConnection(connection, resolvedDirectory),
		enabled: connection !== undefined,
		// Keeps the picker filled while an account change reads the agents again.
		placeholderData: keepPreviousData,
		retry: false,
		staleTime: Number.POSITIVE_INFINITY,
		gcTime: Number.POSITIVE_INFINITY,
		refetchOnMount: false,
		refetchOnReconnect: false,
		refetchOnWindowFocus: false,
	});
}
