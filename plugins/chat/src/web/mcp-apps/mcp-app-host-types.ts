/*
 * The MCP Apps host contract chat's widget frame speaks (the MCP Apps
 * extension, protocol 0.1): where a widget's HTML comes from, and the tool
 * calls and resource reads a widget may make through its host.
 */

/** A widget's HTML (`text/html;profile=mcp-app`), read from its `ui://` resource. */
export interface McpAppResource {
	readonly uri: string;
	readonly mimeType: "text/html;profile=mcp-app";
	readonly html: string;
}

export type McpAppDisplayMode = "inline" | "fullscreen" | "pip";

/** What the host tells a widget about where it is shown (`ui/initialize`). */
export interface McpAppHostContext {
	readonly theme?: "light" | "dark";
	readonly displayMode?: McpAppDisplayMode;
	readonly availableDisplayModes?: readonly McpAppDisplayMode[];
}

export interface McpAppHostInfo {
	readonly name: string;
	readonly version: string;
}

/**
 * What a widget can ask its host for, each scoped to the MCP server that
 * owns the widget (`serverId`).
 */
export interface McpAppsHost {
	loadResource(params: { uri: string; serverId?: string }): Promise<McpAppResource>;
	callTool(params: {
		name: string;
		arguments?: Record<string, unknown>;
		serverId?: string;
	}): Promise<unknown>;
	readResource(params: { uri: string; serverId?: string }): Promise<unknown>;
}
