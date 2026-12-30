import { definePlugin, type PluginEntry } from "@kilo-desktop/kernel";

import { ExternalEditorService } from "./external-editors";
import { provideOpenFiles } from "./open-files";
import { implementOpenTool } from "./open-tool";
import { provideExternalEditors, type ExternalEditorLauncher } from "./provide-external-editors";

export interface FilesMainOptions {
	/** Overrides how external editors are found and launched (tests). */
	readonly editorLauncher?: ExternalEditorLauncher;
}

/**
 * kilo.files in main: `open-files` opens files and tracks what every
 * window's Files panes show, the `open` agent tool opens one for a chat, and
 * `external-editors` opens files in the editors installed on this computer.
 * The files themselves are `kilo.work-sessions/files`.
 */
export function createFilesMainEntry(options: FilesMainOptions = {}): PluginEntry {
	return definePlugin({
		register(sdk) {
			provideOpenFiles(sdk);
			provideExternalEditors(sdk, options.editorLauncher ?? new ExternalEditorService());
			implementOpenTool(sdk);
		},
	});
}
