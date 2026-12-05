import type { CommandHandler, DomainObjectAccess } from "@kilo-desktop/kernel";
import { Chats, type ChatSummary } from "@kilo-desktop/plugin-core/contracts";
import { Panes, type OpenPaneInput } from "@kilo-desktop/plugin-work-sessions/contracts";
import { toast } from "@kilo-desktop/ui/components/sonner";

import {
	chatPaneObject,
	SUBAGENT_PANE_KIND,
	subagentPaneId,
	subagentPaneMetadata,
} from "../../contracts";

/** `kilo.chat/open-subagent`'s arguments: the subagent chat and the work session to open it in. */
interface OpenSubagentArgs {
	readonly workSessionId: string;
	readonly chatId: string;
	readonly title?: string;
}

function isOpenSubagentArgs(args: unknown): args is OpenSubagentArgs {
	const value = args as Partial<OpenSubagentArgs> | null | undefined;
	return (
		typeof value?.workSessionId === "string" &&
		value.workSessionId.length > 0 &&
		typeof value.chatId === "string" &&
		value.chatId.length > 0 &&
		(value.title === undefined || typeof value.title === "string")
	);
}

/** The `Panes.open` input for a subagent chat's pane, or null for malformed arguments. */
export function subagentPaneOpenInput(
	args: unknown,
	chats: Readonly<Record<string, Pick<ChatSummary, "title" | "parentId">>>,
): OpenPaneInput | null {
	if (!isOpenSubagentArgs(args)) return null;
	const chat = chats[args.chatId];
	return {
		workSessionId: args.workSessionId,
		kind: SUBAGENT_PANE_KIND,
		paneId: subagentPaneId(args.chatId),
		title: args.title ?? chat?.title ?? "Subagent",
		object: chatPaneObject(args.chatId),
		metadata: subagentPaneMetadata(chat?.parentId ?? null),
	};
}

/**
 * `kilo.chat/open-subagent`: opens a subagent chat's transcript in its pane,
 * or brings that pane forward. Lets surfaces outside kilo.chat (the session
 * list's subagent rows) open one without knowing the pane's shape.
 */
export function createOpenSubagentCommand(sdk: {
	readonly domainObjects: DomainObjectAccess;
}): CommandHandler {
	return async (args) => {
		const panes = sdk.domainObjects.get(Panes);
		const input = subagentPaneOpenInput(args, sdk.domainObjects.get(Chats)?.getState().chats ?? {});
		if (!panes || !input) return;
		try {
			await panes.methods.open(input);
		} catch (error) {
			toast.error("Could not open the subagent", {
				description: error instanceof Error && error.message ? error.message : undefined,
			});
		}
	};
}
