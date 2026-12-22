import type { PluginDefinitions } from "@kilo-desktop/kernel";

export const PAGES_PLUGIN_ID = "kilo.pages";

export const PAGES_TOOL_RENDERER_ID = "pages-tools";

export const PAGES_PUBLISH_ACTION_ID = "publish-to-pages";

export const PAGES_MCP_TOOLS = [
	"read_page",
	"edit_page",
	"create_page",
	"read_page_changes",
	"delete_page",
	"restore_page",
	"purge_page",
	"move_page",
	"manage_page_comment",
	"list_page_comments",
	"read_asset",
	"create_page_asset_upload",
	"get_access",
	"manage_access",
	"list_pages",
	"search_pages",
	"list_projects",
	"manage_project",
	"delete_project",
] as const;

export type PagesMcpToolName = (typeof PAGES_MCP_TOOLS)[number];

/** kilo.pages exposes no domain objects or extension points of its own yet. */
export const PAGES_DEFINITIONS: PluginDefinitions = {};
