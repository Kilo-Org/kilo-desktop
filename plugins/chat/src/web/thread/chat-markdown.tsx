import { createContext, useContext, useEffect, type ReactNode } from "react";

import type { Contribution } from "@kilo-desktop/kernel";
import { useExtensions } from "@kilo-desktop/kernel/web";
import type { MarkdownRendererExtension } from "@kilo-desktop/ui/components/markdown-extension";
import { preloadMarkdownHighlighter } from "@kilo-desktop/ui/hooks/use-markdown-highlighter";
import { preloadMarkdownMermaid } from "@kilo-desktop/ui/hooks/use-markdown-mermaid";

import { MarkdownExtension, type ChatMarkdownContext, type ComposerFolder } from "../../contracts";
import { useDiffTheme } from "../tools/diff-theme";

const ChatMarkdownContextValue = createContext<ChatMarkdownContext | null>(null);

/** Where the transcript is, for markdown extensions and the agent's pages. */
export function ChatMarkdownProvider({
	workSessionId,
	workspaceFolders,
	children,
}: {
	workSessionId: string;
	workspaceFolders: readonly ComposerFolder[];
	children: ReactNode;
}) {
	const { shiki } = useDiffTheme();
	useEffect(() => {
		void preloadMarkdownHighlighter(shiki);
		void preloadMarkdownMermaid(true);
	}, [shiki]);
	const value = { workSessionId, workspaceFolders };
	return (
		<ChatMarkdownContextValue.Provider value={value}>{children}</ChatMarkdownContextValue.Provider>
	);
}

export function useChatMarkdownContext(): ChatMarkdownContext | null {
	return useContext(ChatMarkdownContextValue);
}

function createExtension(
	contribution: Contribution<typeof MarkdownExtension>,
	context: ChatMarkdownContext,
): MarkdownRendererExtension | null {
	if (typeof contribution.implementation !== "function") return null;
	try {
		return contribution.implementation(context);
	} catch (error) {
		console.error(`[kilo.chat] Markdown extension "${contribution.key}" failed to start.`, error);
		return null;
	}
}

/**
 * The window's `kilo.chat/markdown-extension` contributions, made for this
 * transcript. React Compiler keeps the list while the contributions and the
 * context are unchanged; the renderer starts over whenever it changes.
 */
export function useChatMarkdownExtensions(
	context: ChatMarkdownContext,
): readonly MarkdownRendererExtension[] {
	const contributions = useExtensions(MarkdownExtension);
	return contributions.flatMap((contribution) => {
		const extension = createExtension(contribution, context);
		return extension ? [extension] : [];
	});
}
