import type { MarkdownRendererExtension } from "@kilo-desktop/ui/lib/markdown-extension";

import { FileLinkChip } from "./FileLinkChip.js";
import {
	createFileMarkdownExtension,
	type FileMarkdownLinkProps,
} from "./file-markdown-extension.js";

interface PreviewFileLinkContext {
	readonly onOpenFile: (relativePath: string) => void;
	readonly onRevealInFileManager?: (relativePath: string) => void;
	readonly onCopyPath?: (relativePath: string) => void;
}

function PreviewFileLink({
	fileTarget,
	linkContext,
	parentSuffix,
	requiresWorkspaceFile: _requiresWorkspaceFile,
	...props
}: FileMarkdownLinkProps<PreviewFileLinkContext>) {
	return (
		<FileLinkChip
			{...props}
			fileTarget={fileTarget}
			onOpenFile={(file) => linkContext.onOpenFile(file.relativePath)}
			{...(linkContext.onRevealInFileManager
				? {
						onRevealInFileManager: (file) => linkContext.onRevealInFileManager?.(file.relativePath),
					}
				: {})}
			{...(linkContext.onCopyPath
				? {
						onCopyPath: (file) => linkContext.onCopyPath?.(file.relativePath),
					}
				: {})}
			{...(parentSuffix ? { parentSuffix } : {})}
		/>
	);
}

export function createFilesPreviewMarkdownExtension({
	workspaceDirectory,
	relativePath,
	onOpenFile,
	onRevealInFileManager,
	onCopyPath,
}: {
	readonly workspaceDirectory: string;
	readonly relativePath: string;
	readonly onOpenFile: (relativePath: string) => void;
	readonly onRevealInFileManager?: (relativePath: string) => void;
	readonly onCopyPath?: (relativePath: string) => void;
}): MarkdownRendererExtension {
	return createFileMarkdownExtension({
		workspaceFolders: [{ path: workspaceDirectory, isPrimary: true }],
		relativeTo: relativePath,
		linkContext: {
			onOpenFile,
			...(onRevealInFileManager ? { onRevealInFileManager } : {}),
			...(onCopyPath ? { onCopyPath } : {}),
		},
		Link: PreviewFileLink,
	});
}
