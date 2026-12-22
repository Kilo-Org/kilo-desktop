import { definePlugin } from "@kilo-desktop/kernel";
import { ToolRenderer } from "@kilo-desktop/plugin-chat/contracts";

import { PAGES_TOOL_RENDERER_ID } from "../contracts";
import { pagesToolRenderer } from "./PagesToolCall";

/**
 * kilo.pages's renderer entry: registers the Pages MCP tool-call renderer in
 * kilo.chat so read/write calls display page titles and open externally in the
 * user's browser.
 */
export const pagesWebEntry = definePlugin({
	register(sdk) {
		sdk.extensions.implement(ToolRenderer, PAGES_TOOL_RENDERER_ID, pagesToolRenderer);
	},
});

export default pagesWebEntry;
