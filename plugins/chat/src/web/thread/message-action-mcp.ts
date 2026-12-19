import type { ServerConnection } from "@kilo-desktop/plugin-core/contracts";

import type { MessageActionMcp } from "../../contracts/message-action-mcp";
import { directoryClient } from "../runtime/kilo-client";

/** Use the global instance for both discovery and calls. A workspace can override an MCP alias. */
export function createMessageActionMcp(
	connection: ServerConnection,
	scope: { readonly urls: readonly string[]; readonly tools: readonly string[] },
): MessageActionMcp {
	const client = directoryClient(connection, connection.globalDirectory);
	const urls = new Set(scope.urls);
	const tools = new Set(scope.tools);
	async function destinations() {
		const options = { throwOnError: true, signal: AbortSignal.timeout(15_000) } as const;
		const [config, statuses] = await Promise.all([
			client.config.get({}, options),
			client.mcp.status({}, options),
		]);
		return Object.entries(config.data.mcp ?? {}).flatMap(([id, server]) =>
			"type" in server &&
			server.type === "remote" &&
			server.enabled !== false &&
			urls.has(server.url) &&
			statuses.data[id]?.status === "connected"
				? [{ id, url: server.url }]
				: [],
		);
	}
	return {
		destinations,
		async call({ id, url }, name, args) {
			if (
				!tools.has(name) ||
				!(await destinations()).some((entry) => entry.id === id && entry.url === url)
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
