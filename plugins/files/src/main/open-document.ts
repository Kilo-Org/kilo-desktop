import type { z } from "zod";

import { KernelError, type DomainObjectAccess } from "@kilo-desktop/kernel";
import {
	foldersOfWorkSession,
	Panes,
	resolvePathInFolders,
} from "@kilo-desktop/plugin-work-sessions/contracts";

import type { OpenedFile, openFileInputSchema } from "../contracts/models";
import { absoluteFilePath } from "../contracts/panes";
import { openFile } from "../shared/open-file";

export interface OpenDocumentDependencies {
	readonly domainObjects: DomainObjectAccess;
	readonly existingPaths: (
		workspaceDirectory: string,
		relativePaths: string[],
	) => Promise<string[]>;
}

const reason = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

/** `documents.open`: checks the path is a file of the work session, then shows it there. */
export async function openDocument(
	{ domainObjects, existingPaths }: OpenDocumentDependencies,
	{ workSessionId, path, line, column }: z.output<typeof openFileInputSchema>,
): Promise<OpenedFile> {
	const panes = domainObjects.get(Panes);
	if (!panes) throw new KernelError("UNAVAILABLE", "The session's panes are unavailable.");
	const folders = foldersOfWorkSession({ domainObjects }, workSessionId);
	const resolved = resolvePathInFolders(folders, path);
	if (!resolved) {
		throw new KernelError(
			"VALIDATION",
			folders.length === 0
				? "This chat has no workspace folders, so it cannot open files."
				: `"${path}" is outside this chat's workspace folders: ${folders.map((folder) => folder.path).join(", ")}.`,
		);
	}
	const { workspaceDirectory, relativePath } = resolved;
	if (!relativePath) throw new KernelError("VALIDATION", `"${path}" is a folder, not a file.`);
	let existing: string[];
	try {
		existing = await existingPaths(workspaceDirectory, [relativePath]);
	} catch (cause) {
		throw new KernelError(
			cause instanceof KernelError ? cause.code : "INTERNAL",
			`Could not check whether "${path}" exists: ${reason(cause)}`,
			{ cause },
		);
	}
	if (!existing.includes(relativePath)) {
		throw new KernelError("NOT_FOUND", `File not found (or not a file): "${path}".`);
	}
	const pane = await openFile(panes, {
		workSessionId,
		path: absoluteFilePath(workspaceDirectory, relativePath),
		line,
		column,
	});
	if (!pane) throw new KernelError("UNAVAILABLE", "No pane in this session opens files.");
	return { paneId: pane.id, workspaceDirectory, relativePath };
}
