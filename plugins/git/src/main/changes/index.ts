import { KernelError, type PluginSdk } from "@kilo-desktop/kernel";
import {
	foldersOfWorkSession,
	Panes,
	resolvePathInFolders,
} from "@kilo-desktop/plugin-work-sessions/contracts";

import { Changes, CHANGES_PANE_KIND, CHANGES_PANE_METADATA } from "../../contracts";

/** Provides `kilo.git/changes`: the pane is a singleton, so opening it again reuses it. */
export function activateChanges(sdk: PluginSdk): void {
	sdk.domainObjects.provide(Changes, (ctx) => ({
		initialState: {},
		methods: {
			open: async ({ workSessionId, path }) => {
				const panes = ctx.domainObjects.get(Panes);
				if (!panes) throw new KernelError("UNAVAILABLE", "The session's panes are unavailable.");
				const folders = foldersOfWorkSession(ctx, workSessionId);
				if (folders.length === 0) {
					throw new KernelError(
						"VALIDATION",
						"This chat has no workspace folders, so it has no changes to show.",
					);
				}
				const target = path ? resolvePathInFolders(folders, path) : undefined;
				if (target === null) {
					throw new KernelError(
						"VALIDATION",
						`"${path}" is outside this chat's workspace folders: ${folders.map((folder) => folder.path).join(", ")}.`,
					);
				}
				const metadata = target
					? {
							[CHANGES_PANE_METADATA.workspaceDirectory]: target.workspaceDirectory,
							...(target.relativePath
								? { [CHANGES_PANE_METADATA.revealPath]: target.relativePath }
								: {}),
							[CHANGES_PANE_METADATA.revealRequest]: crypto.randomUUID(),
						}
					: undefined;
				const pane = await panes.methods.open({
					workSessionId,
					kind: CHANGES_PANE_KIND,
					...(metadata ? { metadata } : {}),
				});
				return {
					paneId: pane.id,
					...(target ? { workspaceDirectory: target.workspaceDirectory } : {}),
					...(target?.relativePath ? { relativePath: target.relativePath } : {}),
				};
			},
		},
	}));
}
