import type { QueryClient } from "@tanstack/react-query";

import type { PluginSdk } from "@kilo-desktop/kernel";
import { Composer } from "@kilo-desktop/plugin-chat/contracts";
import { Notifications } from "@kilo-desktop/plugin-shell/contracts";
import {
	foldersOfWorkSession,
	resolvePathInFolders,
	ResourceAction,
	singleResource,
	type ResourceActionTarget,
} from "@kilo-desktop/plugin-work-sessions/contracts";

import { ExternalEditors, externalEditorIdSchema } from "../contracts/external-editors.js";
import { basename, FILE_ENTITY } from "../contracts/panes.js";
import {
	cachedInstalledEditors,
	externalEditorLabel,
	externalEditorsQuery,
} from "./external-editors/external-editor-list.js";
import { FILE_MENTION_SOURCE, fileMentionId } from "./mentions/file-mention.js";
import { toastError } from "./report-error.js";

/** The file or folder a target names, with where it sits in the work session's folders. */
function located(sdk: PluginSdk, target: ResourceActionTarget) {
	const resource = singleResource(target);
	if (resource?.ref.type !== FILE_ENTITY || !resource.ref.id) return null;
	const folders = foldersOfWorkSession(sdk, target.workSessionId);
	const resolved = resolvePathInFolders(folders, resource.ref.id);
	return {
		path: resource.ref.id,
		directory: resource.directory === true,
		folders,
		inFolder: resolved?.relativePath ? resolved : null,
	};
}

/**
 * kilo.files' resource actions, offered wherever a file or folder is shown
 * (the explorer's menu, a tab's menu): open it in an installed external
 * editor, and add it to the work session's composer as an `@` mention.
 * The editors are listed once, when `external-editors` arrives, so the menu can
 * offer them at once: `choices` only reads that cache, as menus call it
 * while rendering.
 */
export function implementFilesResourceActions(sdk: PluginSdk, queries: QueryClient): void {
	const toast = (title: string) => (error: unknown) =>
		toastError(sdk.domainObjects.get(Notifications), title, error);
	sdk.extensions.implementWith(ResourceAction, "open-with", (ctx) => {
		ctx.domainObjects.track(ExternalEditors, {
			added: (editors) => void queries.prefetchQuery(externalEditorsQuery(editors)),
			removed: () => {},
		});
		return {
			appliesTo: (target) => located(sdk, target)?.inFolder != null,
			choices: () =>
				(cachedInstalledEditors(queries) ?? []).map((id) => ({
					id,
					title: externalEditorLabel(id),
				})),
			run: async (target, choiceId) => {
				const inFolder = located(sdk, target)?.inFolder;
				const editor = externalEditorIdSchema.safeParse(choiceId);
				const editors = ctx.domainObjects.get(ExternalEditors);
				if (!inFolder || !editor.success || !editors) return;
				await editors.methods
					.open({ ...inFolder, editor: editor.data })
					.catch(toast(`Could not open in ${externalEditorLabel(editor.data)}`));
			},
		};
	});

	sdk.extensions.implement(ResourceAction, "add-to-chat", {
		appliesTo: (target) =>
			located(sdk, target) !== null && sdk.domainObjects.get(Composer) !== null,
		run: async (target) => {
			const file = located(sdk, target);
			const composer = sdk.domainObjects.get(Composer);
			if (!file || !composer) return;
			await composer.methods
				.insertMention({
					workSessionId: target.workSessionId,
					source: FILE_MENTION_SOURCE,
					id: fileMentionId(file.path, file.folders, file.directory),
					label: basename(file.path),
				})
				.catch(toast("Could not add to chat"));
		},
	});
}
