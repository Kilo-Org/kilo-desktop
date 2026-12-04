import { useExtensions } from "@kilo-desktop/kernel/web";
import { ResourceAction } from "@kilo-desktop/plugin-work-sessions/contracts";
import type { MarkdownRendererExtension } from "@kilo-desktop/ui/lib/markdown-extension";

import { FileLinkChip, type FileLinkChipProps } from "./FileLinkChip.js";
import { fileLinkMenuGroups } from "./file-link-menu.js";
import {
	createFileMarkdownExtension,
	type FileMarkdownLinkProps,
} from "./file-markdown-extension.js";

interface PreviewFileLinkContext {
	readonly onOpenFile: (relativePath: string) => void;
	readonly workSessionId?: string;
}

function PreviewResourceFileLinkChip({
	workSessionId,
	fileTarget,
	onOpenFile,
	...props
}: Omit<FileLinkChipProps, "menuGroups"> & {
	readonly workSessionId: string;
}) {
	const menuGroups = fileLinkMenuGroups({
		contributions: useExtensions(ResourceAction),
		workSessionId,
		fileTarget,
		onOpen: () => onOpenFile(fileTarget),
	});
	return (
		<FileLinkChip
			{...props}
			fileTarget={fileTarget}
			menuGroups={menuGroups}
			onOpenFile={onOpenFile}
		/>
	);
}

function PreviewFileLink({
	fileTarget,
	linkContext,
	parentSuffix,
	requiresWorkspaceFile: _requiresWorkspaceFile,
	...props
}: FileMarkdownLinkProps<PreviewFileLinkContext>) {
	const open = (file: typeof fileTarget) => linkContext.onOpenFile(file.relativePath);
	if (linkContext.workSessionId) {
		return (
			<PreviewResourceFileLinkChip
				{...props}
				fileTarget={fileTarget}
				onOpenFile={open}
				workSessionId={linkContext.workSessionId}
				{...(parentSuffix ? { parentSuffix } : {})}
			/>
		);
	}
	return (
		<FileLinkChip
			{...props}
			fileTarget={fileTarget}
			onOpenFile={open}
			{...(parentSuffix ? { parentSuffix } : {})}
		/>
	);
}

export function createFilesPreviewMarkdownExtension({
	workspaceDirectory,
	relativePath,
	onOpenFile,
	workSessionId,
}: {
	readonly workspaceDirectory: string;
	readonly relativePath: string;
	readonly onOpenFile: (relativePath: string) => void;
	readonly workSessionId?: string;
}): MarkdownRendererExtension {
	return createFileMarkdownExtension({
		workspaceFolders: [{ path: workspaceDirectory, isPrimary: true }],
		relativeTo: relativePath,
		linkContext: {
			onOpenFile,
			...(workSessionId ? { workSessionId } : {}),
		},
		Link: PreviewFileLink,
	});
}
