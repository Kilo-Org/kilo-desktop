import {
	KernelError,
	KernelTrash,
	type DomainObjectAccess,
	type PluginSdk,
} from "@kilo-desktop/kernel";

import { Files, Vcs, Workspaces } from "../../contracts/model";
import { FilesService } from "./files-service";
import { createVcsStatusLookup } from "./vcs-status";

/** A folder's files may be used when it is a workspace folder or one of its managed worktrees. */
function authorizeFolder(domainObjects: DomainObjectAccess) {
	return async (canonicalWorkspaceDirectory: string): Promise<void> => {
		const workspaces = domainObjects.get(Workspaces);
		if (!workspaces) throw new KernelError("UNAVAILABLE", "Workspaces are unavailable.");
		const { allowed } = await workspaces.methods.authorize({
			path: canonicalWorkspaceDirectory,
			rule: "folder",
		});
		if (!allowed) throw new KernelError("VALIDATION", "Workspace directory is not registered.");
	};
}

/**
 * The `files` domain object: origin's file service, which re-authorizes its
 * folder on every call and keeps targets inside it after resolving symlinks.
 */
export function activateFiles(sdk: PluginSdk): void {
	sdk.domainObjects.provide(Files, (ctx) => {
		const service = new FilesService({
			authorize: authorizeFolder(ctx.domainObjects),
			trash: async (absolutePath) => {
				const trash = ctx.domainObjects.get(KernelTrash);
				if (!trash)
					throw new KernelError("UNAVAILABLE", "Moving files to the trash is unavailable.");
				await trash.methods.moveToTrash({ path: absolutePath });
			},
			vcsStatus: createVcsStatusLookup(
				() => ctx.extensions.exclusive(Vcs).winner?.implementation,
				ctx.logger,
			),
		});
		return {
			initialState: {},
			methods: {
				list: ({ workspaceDirectory }) => service.list(workspaceDirectory),
				listFiles: ({ workspaceDirectory }) => service.listFiles(workspaceDirectory),
				resolveFileLink: ({ workspaceDirectory, relativePath }) =>
					service.resolveFileLink(workspaceDirectory, relativePath),
				existingPaths: async ({ workspaceDirectory, relativePaths }) => ({
					paths: await service.existingPaths(workspaceDirectory, relativePaths),
				}),
				resolve: async ({ workspaceDirectory, relativePath }) => ({
					path: await service.resolveEntryPath(workspaceDirectory, relativePath),
				}),
				read: ({ workspaceDirectory, relativePath }) =>
					service.read(workspaceDirectory, relativePath),
				create: ({ workspaceDirectory, relativePath, contents }) =>
					service.create(workspaceDirectory, relativePath, contents),
				write: ({ workspaceDirectory, relativePath, contents, expectedRevision, force }) =>
					service.write(workspaceDirectory, relativePath, contents, expectedRevision, force),
				vcsStatus: async ({ workspaceDirectory }) => {
					const entries = await service.vcsStatus(workspaceDirectory);
					return entries === null ? null : { entries };
				},
				rename: ({ workspaceDirectory, relativePath, newName }) =>
					service.rename(workspaceDirectory, relativePath, newName),
				trash: ({ workspaceDirectory, relativePath }) =>
					service.trash(workspaceDirectory, relativePath),
			},
		};
	});
}
