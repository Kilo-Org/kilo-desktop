import type { ServerConnection } from "@kilo-desktop/plugin-core/contracts";

import { normalizeMcpEndpointUrl, type MessageActionMcp } from "../../contracts/message-action-mcp";
import { directoryClient } from "../runtime/kilo-client";

/** Use the global instance for both discovery and calls. A workspace can override an MCP alias. */
export function createMessageActionMcp(
	connection: ServerConnection,
	scope: { readonly urls: readonly string[]; readonly tools: readonly string[] },
): MessageActionMcp {
	const client = directoryClient(connection, connection.globalDirectory);
	const urls = new Set(
		scope.urls.flatMap((url) => {
			const normalized = normalizeMcpEndpointUrl(url);
			return normalized ? [normalized] : [];
		}),
	);
	const tools = new Set(scope.tools.map((tool) => tool.trim()).filter(Boolean));
	async function destinations() {
		if (!urls.size || !tools.size) return [];
		const options = { throwOnError: true, signal: AbortSignal.timeout(15_000) } as const;
		const [config, statuses] = await Promise.all([
			client.config.get({}, options),
			client.mcp.status({}, options),
		]);
		return Object.entries(config.data?.mcp ?? {}).flatMap(([id, server]) => {
			if (
				!server ||
				typeof server !== "object" ||
				!("type" in server) ||
				server.type !== "remote" ||
				server.enabled === false ||
				typeof server.url !== "string"
			) {
				return [];
			}
			const url = normalizeMcpEndpointUrl(server.url);
			return url && urls.has(url) && statuses.data?.[id]?.status === "connected"
				? [{ id, url }]
				: [];
		});
	}
	return {
		destinations,
		async call({ id, url }, name, args) {
			const expectedUrl = normalizeMcpEndpointUrl(url);
			if (
				!expectedUrl ||
				!tools.has(name) ||
				!(await destinations()).some((entry) => entry.id === id && entry.url === expectedUrl)
			) {
				throw new Error("The selected MCP tool is unavailable.");
			}
			const result = await client.mcp.callTool(
				{ server: id, name, arguments: args },
				{ throwOnError: true, signal: AbortSignal.timeout(30_000) },
			);
			return result.data;
		},
	};
}
