import { definePlugin } from "@kilo-desktop/kernel";
import { MessageAction, ToolRenderer } from "@kilo-desktop/plugin-chat/contracts";
import { FileUpIcon } from "lucide-react";

import { PAGES_PUBLISH_ACTION_ID, PAGES_TOOL_RENDERER_ID } from "../contracts";
import { pagesToolRenderer } from "./PagesToolCall";
import { PublishReplyDialog } from "./PublishReplyDialog";

export const pagesWebEntry = definePlugin({
	register(sdk) {
		sdk.extensions.implement(MessageAction, PAGES_PUBLISH_ACTION_ID, {
			icon: FileUpIcon,
			Dialog: PublishReplyDialog,
		});
		sdk.extensions.implement(ToolRenderer, PAGES_TOOL_RENDERER_ID, pagesToolRenderer);
	},
});

export default pagesWebEntry;
