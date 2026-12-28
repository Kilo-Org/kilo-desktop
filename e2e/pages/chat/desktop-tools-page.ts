import { getPage } from "@anaconda/playwright-utils/page-utils";
import { expect } from "@playwright/test";

import {
	kiloServerConnection,
	type KiloServerConnection as KiloConnection,
} from "./agent-session.js";

type McpCallResult = { content: { type: string; text?: string }[]; isError?: boolean };

/** Kilo connects to its MCP servers lazily, after its first config read. */
const MCP_CONNECT_TIMEOUT_MS = 60_000;

/**
 * Drives the path Kilo uses to reach the app's agent tools: plugins contribute
 * them to `kilo.core/tool`, kilo.core's gateway serves them as Kilo's
 * `desktop` MCP server, and Kilo calls them. Everything goes through the Kilo
 * server's own API, so no model or chat is involved; kilo.chat's
 * `html_render` is the probe.
 */
export class DesktopToolsPage {
	async verifyKiloConnectedToDesktopTools(): Promise<void> {
		const connection = await this.connection();
		await expect
			.poll(() => this.desktopMcpStatus(connection), {
				message: "Kilo should report the Desktop tool server as connected",
				timeout: MCP_CONNECT_TIMEOUT_MS,
			})
			.toBe("connected");
	}

	/**
	 * Calls kilo.chat's `html_render` (wire name `desktop_chat_html_render`) with no chat attached. It only answers
	 * that a page needs a Kilo chat to be seen — proof the call crossed Kilo →
	 * the gateway → kilo.chat's tool without touching any state.
	 */
	async verifyDesktopToolCallReachesTheApp(): Promise<void> {
		const connection = await this.connection();
		await expect
			.poll(
				async () => {
					const result = await this.callDesktopTool(connection, "chat_html_render", {
						title: "Probe",
						html: "<p>probe</p>",
					});
					return result.content.map((part) => part.text ?? "").join("\n");
				},
				{
					message: "kilo.chat's html_render tool should answer through Kilo",
					timeout: MCP_CONNECT_TIMEOUT_MS,
				},
			)
			.toContain("Kilo Desktop chat");
	}

	/**
	 * Calls kilo.work-sessions' `open_work_session` with no chat attached: it
	 * refuses before creating anything, so the refusal proves the tool is served.
	 */
	async verifyOpenWorkSessionNeedsAChat(): Promise<void> {
		const connection = await this.connection();
		await expect
			.poll(
				async () => {
					const result = await this.callDesktopTool(
						connection,
						"work_sessions_open_work_session",
						{},
					);
					return result.content.map((part) => part.text ?? "").join("\n");
				},
				{
					message: "open_work_session should answer through Kilo that it needs a chat",
					timeout: MCP_CONNECT_TIMEOUT_MS,
				},
			)
			.toContain("originating Kilo chat session");
	}

	private connection(): Promise<KiloConnection> {
		return kiloServerConnection();
	}

	private async desktopMcpStatus(connection: KiloConnection): Promise<string | undefined> {
		return getPage().evaluate(async (currentConnection) => {
			const authorization = `Basic ${btoa(`${currentConnection.username}:${currentConnection.password}`)}`;
			const response = await fetch(`${currentConnection.baseUrl}/mcp`, {
				headers: { Authorization: authorization },
				cache: "no-store",
			});
			if (!response.ok) return undefined;
			const statuses = (await response.json()) as Record<string, { status: string }>;
			return statuses.desktop?.status;
		}, connection);
	}

	private async callDesktopTool(
		connection: KiloConnection,
		name: string,
		args: Record<string, unknown>,
	): Promise<McpCallResult> {
		return getPage().evaluate(
			async ({ currentConnection, toolName, toolArgs }) => {
				const authorization = `Basic ${btoa(`${currentConnection.username}:${currentConnection.password}`)}`;
				const response = await fetch(`${currentConnection.baseUrl}/experimental/mcp/call-tool`, {
					method: "POST",
					headers: { Authorization: authorization, "content-type": "application/json" },
					body: JSON.stringify({ server: "desktop", name: toolName, arguments: toolArgs }),
				});
				if (!response.ok) return { content: [{ type: "text", text: `HTTP ${response.status}` }] };
				return (await response.json()) as McpCallResult;
			},
			{ currentConnection: connection, toolName: name, toolArgs: args },
		);
	}
}
