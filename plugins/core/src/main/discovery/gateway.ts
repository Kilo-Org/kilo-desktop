import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { z } from "zod";

import type { Grant } from "./authorization";
import { evidence, readText } from "./gateway-results";
import { jiraReads, slackReads } from "./gateway-tools";
import type { DiscoveryTool } from "./runner";

const endpoints = {
	slack: "https://mcp.slack.com/mcp",
	jira: "https://mcp.atlassian.com/v2/mcp",
};

/** A single run owns this client and its evidence. Closing stops dispatch, but
 * leaves the evidence available to verify the run's final proposals. */
export async function openGateway(
	source: "slack" | "jira",
	grant: Grant,
	signal: AbortSignal,
	fetcher: typeof fetch = fetch,
) {
	const results = evidence(grant.scopes);
	const options = { signal, timeout: 15_000 };
	let revoked = false;
	const failure = () => new Error(revoked ? "Reconnect required" : "Discovery read failed");
	const client = new Client({ name: "kilo-desktop", version: "1" }, { listMaxPages: 8 });
	if (signal.aborted || !grant.token) throw failure();
	const transport = new StreamableHTTPClientTransport(new URL(endpoints[source]), {
		requestInit: { headers: { Authorization: `Bearer ${grant.token}` } },
		async fetch(url, init) {
			// Legacy MCP cancels the RPC, not its HTTP request or response stream.
			const signals = [signal, AbortSignal.timeout(options.timeout)];
			if (init?.signal) signals.push(init.signal);
			const response = await fetcher(url, {
				...init,
				signal: AbortSignal.any(signals),
				credentials: "omit",
				redirect: "error",
				cache: "no-store",
			});
			if (response.status === 401) revoked = true;
			return response;
		},
	});
	const available = new Set<string>();
	try {
		await client.connect(transport, options);
		const { tools } = await client.listTools({}, options);
		for (const tool of tools) available.add(tool.name);
	} catch {
		await client.close();
		throw failure();
	}
	const reads = source === "slack" ? slackReads(grant.scopes) : jiraReads(grant.scopes, available);
	let checked = false;
	return {
		tools: [...reads]
			.filter(([name]) => available.has(name))
			.map<DiscoveryTool>(([name, read]) => ({
				name: source === "slack" ? name : `jira_${name}`,
				description: read.description,
				inputSchema: z.toJSONSchema(read.schema),
				async execute(args: Record<string, unknown>) {
					if (signal.aborted || revoked) throw failure();
					const parsed = read.schema.safeParse(args);
					if (!parsed.success) throw new Error("Invalid discovery arguments");
					const site =
						source === "jira" && !read.metadata ? results.site(parsed.data.cloudId) : undefined;
					let blocks: string[] | null;
					try {
						const result = await client.callTool({ name, arguments: parsed.data }, options);
						blocks = readText(result, grant.token);
					} catch {
						throw failure();
					}
					if (!blocks) revoked = true;
					if (!blocks || signal.aborted || revoked) throw failure();
					const data = blocks.join("\n");
					if (name === "getAccessibleAtlassianResources") results.resources(data);
					if (name === "discover") {
						for (const [, operation] of data.matchAll(/"name":"(\w+)"/g)) {
							if (operation && reads.has(operation)) available.add(operation);
						}
					}
					if (!read.metadata) {
						if (site) results.jira(data, site);
						else results.slack(blocks, name === "slack_read_thread");
						checked = true;
					}
					return JSON.stringify({ source, untrusted: true, data });
				},
			})),
		close: () => client.close(),
		checked: () => checked,
		revoked: () => revoked,
		hasEvidence: results.hasEvidence,
		hasCrossLink: results.hasCrossLink,
		linkedIssue: results.linkedIssue,
		label: results.label,
	};
}
