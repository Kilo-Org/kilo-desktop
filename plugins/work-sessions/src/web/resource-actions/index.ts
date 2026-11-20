import type { PluginSdk } from "@kilo-desktop/kernel";
import { revealInOsLabel } from "@kilo-desktop/ui/lib/reveal-in-file-manager";

import {
	FileObjectType,
	ResourceAction,
	singleResource,
	type ResourceActionTarget,
} from "../../contracts";
import { foldersOfWorkSession, isInFolders } from "../shared/pane-path";
import { copyPath, revealPath } from "../shared/path-actions";

/** The absolute path of a target's one file or folder; undefined for anything else. */
function targetPath(target: ResourceActionTarget): string | undefined {
	const resource = singleResource(target);
	return resource?.ref.type === FileObjectType.id && resource.ref.id ? resource.ref.id : undefined;
}

/**
 * kilo.work-sessions' own resource actions, shown wherever a file or folder
 * is (a tab's menu, the Files explorer): copy its path, absolute or relative
 * to the work session's folders, and reveal it in the file manager — only
 * inside the session's folders, the only paths the workspaces' reveal takes.
 */
export function activateResourceActions(sdk: PluginSdk): void {
	const copy = (relative: boolean) => ({
		appliesTo: (target: ResourceActionTarget) => targetPath(target) !== undefined,
		run: async (target: ResourceActionTarget) => {
			const path = targetPath(target);
			if (path) await copyPath(sdk, { path, workSessionId: target.workSessionId, relative });
		},
	});
	sdk.extensions.implement(ResourceAction, "copy-path", copy(false));
	sdk.extensions.implement(ResourceAction, "copy-relative-path", copy(true));
	sdk.extensions.implement(ResourceAction, "reveal-in-file-manager", {
		title: () => revealInOsLabel(),
		appliesTo: (target) => {
			const path = targetPath(target);
			return (
				path !== undefined && isInFolders(path, foldersOfWorkSession(sdk, target.workSessionId))
			);
		},
		run: async (target) => {
			const path = targetPath(target);
			if (path) await revealPath(sdk, path);
		},
	});
}
