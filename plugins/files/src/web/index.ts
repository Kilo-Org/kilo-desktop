import { definePlugin, KernelCommand, type PluginSdk } from "@kilo-desktop/kernel";
import { ComposerMention, MarkdownExtension } from "@kilo-desktop/plugin-chat/contracts";
import { PaneKind, Panes, WorkSessionsWindow } from "@kilo-desktop/plugin-work-sessions/contracts";

import { Documents, FILES_PANE_KIND, filePanePath, OpenFiles } from "../contracts/index.js";
import { OpenDocuments } from "./open-documents.js";
import { createFilesQueryClient } from "./documents.js";
import { FilesTabIcon } from "./file-icons/FilesTabIcon.js";
import { FilesPane, withFilesRuntime, type FilesRuntime } from "./FilesPane.js";
import { refetchOnWindowFocus } from "./focus-refetch.js";
import { createFilesMarkdownExtension } from "./markdown/FilesMarkdownExtension.js";
import { createFileMentionSource } from "./mentions/file-mention-source.js";
import { implementFilesResourceActions } from "./resource-actions.js";

/**
 * Connects the window's open documents to main's `open-files`: this window
 * starts with none there (a reloaded window's old panes are gone) and
 * follows the renames any window announces.
 */
function shareOpenDocuments(sdk: PluginSdk, documents: OpenDocuments): () => void {
	let stopFollowing: (() => void) | undefined;
	const stopTracking = sdk.domainObjects.track(OpenFiles, {
		added: (openFiles) => {
			stopFollowing?.();
			stopFollowing = openFiles.on("moved", (moved) => documents.follow(moved));
			openFiles.methods.reset(undefined).then(
				() => documents.republish(),
				() => undefined,
			);
		},
		removed: () => {
			stopFollowing?.();
			stopFollowing = undefined;
		},
	});
	return () => {
		stopTracking();
		stopFollowing?.();
	};
}

/**
 * kilo.files' renderer entry: the Files pane kind (explorer and file panes,
 * with a close guard for unsaved edits) and Open Files (⌘⇧E, shown or opened
 * through kilo.work-sessions' window), `@` file mentions in the composer, file links
 * in the agent's replies, and the "Open with" and "Add to chat" actions on
 * files and folders. The window keeps one cache of kilo.files reads for them.
 */
export const filesWebEntry = definePlugin({
	activate(sdk) {
		const runtime: FilesRuntime = {
			queries: createFilesQueryClient(),
			documents: new OpenDocuments(() => sdk.domainObjects.get(OpenFiles)),
		};
		sdk.onDispose(() => runtime.queries.clear());
		sdk.onDispose(refetchOnWindowFocus(runtime.queries));
		sdk.onDispose(shareOpenDocuments(sdk, runtime.documents));

		sdk.extensions.implement(PaneKind, "files", {
			component: withFilesRuntime(runtime, FilesPane),
			icon: FilesTabIcon,
			canClose: runtime.documents.canClose,
			path: filePanePath,
		});
		sdk.extensions.implement(KernelCommand, "open", () =>
			sdk.domainObjects.get(WorkSessionsWindow)?.methods.openPane({ kind: FILES_PANE_KIND }),
		);
		sdk.extensions.implement(
			ComposerMention,
			"files",
			createFileMentionSource(runtime.queries, () => sdk.domainObjects.get(Documents)),
		);
		implementFilesResourceActions(sdk, runtime.queries);
		sdk.extensions.implement(
			MarkdownExtension,
			"file-links",
			createFilesMarkdownExtension({
				queries: runtime.queries,
				documents: () => sdk.domainObjects.get(Documents),
				panes: () => sdk.domainObjects.get(Panes),
			}),
		);
	},
});
