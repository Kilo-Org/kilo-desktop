import { memo } from "react";

import { MarkdownContent } from "@kilo-desktop/ui/components/markdown-content";
import type { MarkdownRendererExtension } from "@kilo-desktop/ui/lib/markdown-extension";
import { INLINE_DATA_IMAGES } from "@kilo-desktop/ui/lib/markdown-inline-images";

import type { ChatMarkdownContext } from "../../contracts";
import { useDiffTheme } from "../tools/diff-theme";
import { useChatMarkdownContext, useChatMarkdownExtensions } from "./chat-markdown";
import { useMarkdownViewer } from "./markdown-viewer";
import { useShellCopyText } from "./use-shell-copy-text";

const NO_MARKDOWN_CONTEXT: ChatMarkdownContext = { workSessionId: "", workspaceFolders: [] };

/**
 * Markdown `text` (an agent reply, reasoning), streamed in by `@pierre/words`
 * while `streaming`, with code highlighted in the window's theme, images
 * (inline `data:image/…` ones too) and diagrams that open in the transcript's
 * viewer, and `kilo.chat/markdown-extension` contributions applied.
 */
const MarkdownTextImpl = ({ text, streaming = false }: { text: string; streaming?: boolean }) => {
	const context = useChatMarkdownContext() ?? NO_MARKDOWN_CONTEXT;
	const contributed = useChatMarkdownExtensions(context);
	// React Compiler keeps this list while `contributed` is unchanged: Words
	// starts over whenever its extensions change identity.
	const extensions: readonly MarkdownRendererExtension[] = [...contributed, INLINE_DATA_IMAGES];
	const { shiki } = useDiffTheme();
	const copyText = useShellCopyText();
	const { attach, openMermaid, onClick, onKeyDown } = useMarkdownViewer();
	return (
		<div ref={attach} className="contents">
			<MarkdownContent
				text={text}
				streaming={streaming}
				extensions={extensions}
				codeTheme={shiki}
				onCopyCode={(code) => void copyText(code).catch(() => undefined)}
				{...(openMermaid ? { onExpandMermaid: openMermaid } : {})}
				onClick={onClick}
				onKeyDown={onKeyDown}
				data-qa-id="chat-markdown"
			/>
		</div>
	);
};

export const MarkdownText = memo(MarkdownTextImpl);
