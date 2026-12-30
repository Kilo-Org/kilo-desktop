import { access } from "node:fs/promises";
import path from "node:path";

import {
	environmentReady,
	KernelError,
	type DomainObjectAccess,
	type PluginSdk,
} from "@kilo-desktop/kernel";
import { resolvePathInFolders, Workspaces } from "@kilo-desktop/plugin-work-sessions/contracts";

import { ExternalEditors, type ExternalEditorId } from "../contracts/external-editors";

export interface ExternalEditorLauncher {
	listAvailable(): Promise<readonly ExternalEditorId[]>;
	open(editor: ExternalEditorId, targetPath: string): Promise<void>;
}

/** The `external-editors` domain object. Editors are found on PATH, so both methods wait for the complete environment. */
export function provideExternalEditors(sdk: PluginSdk, launcher: ExternalEditorLauncher): void {
	sdk.domainObjects.provide(ExternalEditors, (ctx) => ({
		initialState: {},
		methods: {
			list: async () => {
				await environmentReady(ctx);
				return { editors: [...(await launcher.listAvailable())] };
			},
			open: async ({ workspaceDirectory, relativePath, editor }) => {
				await environmentReady(ctx);
				const target = await entryInFolder(ctx.domainObjects, workspaceDirectory, relativePath);
				await launcher.open(editor, target);
				return { opened: true as const };
			},
		},
	}));
}

/**
 * An existing file or folder in a workspace folder, symlinks resolved. Being
 * in some workspace folder isn't enough: a symlink may lead into another one.
 */
async function entryInFolder(
	domainObjects: DomainObjectAccess,
	workspaceDirectory: string,
	relativePath: string,
): Promise<string> {
	const workspaces = domainObjects.get(Workspaces);
	if (!workspaces) throw new KernelError("UNAVAILABLE", "Workspaces are unavailable.");
	const { path: folder } = await workspaces.methods.authorize({
		path: workspaceDirectory,
		rule: "folder",
	});
	if (!folder) throw new KernelError("VALIDATION", "Workspace directory is not registered.");
	const { path: entry } = await workspaces.methods.authorize({
		path: path.join(folder, relativePath),
		rule: "inside",
	});
	if (!entry || !resolvePathInFolders([{ path: folder, isPrimary: true }], entry)) {
		throw new KernelError("VALIDATION", "File path escapes the workspace.");
	}
	await access(entry).catch(() => {
		throw new KernelError("NOT_FOUND", "File not found.");
	});
	return entry;
}
