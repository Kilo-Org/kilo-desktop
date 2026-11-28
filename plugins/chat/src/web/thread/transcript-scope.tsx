import type { ReactNode } from "react";

import type { ComposerFolder } from "../../contracts";
import { RevertPendingProvider } from "../checkpoints/revert-pending";
import { PendingInteractionsProvider } from "../interactions/PendingInteractionsContext";
import { KiloMcpAppsHostProvider } from "../mcp-apps/mcp-apps-host";
import { SubagentActivityProvider } from "../subagents/SubagentActivityContext";
import { PierreDiffProvider } from "../tools/PierreDiffProvider";
import { ToolRenderersProvider } from "../tools/tool-renderers";
import { ChatMarkdownProvider } from "./chat-markdown";
import { ChatLightboxProvider } from "./lightbox/chat-lightbox";

/**
 * What a chat's transcript renders inside: tool renderers, markdown, diffs,
 * MCP Apps, subagents, prompts, reverts and the media lightbox. It reads the
 * chat named by the enclosing `ChatSessionProvider` from the window's store.
 */
export function TranscriptProviders({
	workSessionId,
	workspaceFolders,
	children,
}: {
	/** Null before the work session exists (the New Session page): no transcript to render. */
	workSessionId: string | null;
	workspaceFolders: readonly ComposerFolder[];
	children: ReactNode;
}) {
	const scoped = (
		<ToolRenderersProvider>
			<PierreDiffProvider>
				<KiloMcpAppsHostProvider>
					<SubagentActivityProvider>
						<PendingInteractionsProvider>
							<RevertPendingProvider>
								<ChatLightboxProvider>{children}</ChatLightboxProvider>
							</RevertPendingProvider>
						</PendingInteractionsProvider>
					</SubagentActivityProvider>
				</KiloMcpAppsHostProvider>
			</PierreDiffProvider>
		</ToolRenderersProvider>
	);
	if (!workSessionId) return scoped;
	return (
		<ChatMarkdownProvider workSessionId={workSessionId} workspaceFolders={workspaceFolders}>
			{scoped}
		</ChatMarkdownProvider>
	);
}
