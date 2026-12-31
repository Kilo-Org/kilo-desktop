import type { PluginSdk } from "@kilo-desktop/kernel";

import { registerMcpAppHost } from "./mcp-app-host";
import { implementHtmlRenderTool } from "./tool";

/**
 * The agent's HTML pages: the `html_render` tool and the `mcp-app` embedded
 * host that frames them and MCP App widgets.
 */
export function activateHtmlRender(sdk: PluginSdk): void {
	implementHtmlRenderTool(sdk);
	registerMcpAppHost(sdk);
}
