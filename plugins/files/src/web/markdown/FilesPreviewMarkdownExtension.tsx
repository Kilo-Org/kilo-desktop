import type { MarkdownRendererExtension } from "@kilo-desktop/ui/lib/markdown-extension";

import { FileLinkChip } from "./FileLinkChip.js";
import {
	createFileMarkdownExtension,
	type FileMarkdownLinkProps,
} from "./file-markdown-extension.js";

interface PreviewFileLinkContext {
	readonly onOpenFile: (relativePath: string) => void;
}

function PreviewFileLink({
	fileTarget,
	linkContext,
	parentSuffix,
}: FileMarkdownLinkProps<PreviewFileLinkContext>) {
	return (
		<FileLinkChip
			fileTarget={fileTarget}
			onOpenFile={(file) => linkContext.onOpenFile(file.relativePath)}
			{...(parentSuffix ? { parentSuffix } : {})}
		/>
	);
}

/**
 * The Files markdown preview's file links: links and inline code naming a
 * workspace file (relative to the previewed file) become chips that open it.
 */
export function createFilesPreviewMarkdownExtension({
	workspaceDirectory,
	relativePath,
	onOpenFile,
}: {
	readonly workspaceDirectory: string;
	readonly relativePath: string;
	readonly onOpenFile: (relativePath: string) => void;
}): MarkdownRendererExtension {
	return createFileMarkdownExtension({
		workspaceFolders: [{ path: workspaceDirectory, isPrimary: true }],
		relativeTo: relativePath,
		linkContext: { onOpenFile },
		Link: PreviewFileLink,
	});
}
