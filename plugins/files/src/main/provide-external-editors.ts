import { environmentReady, KernelError, type PluginSdk } from "@kilo-desktop/kernel";
import { Files } from "@kilo-desktop/plugin-work-sessions/contracts";

import { ExternalEditors, type ExternalEditorId } from "../contracts";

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
			open: async ({ editor, ...file }) => {
				await environmentReady(ctx);
				const files = ctx.domainObjects.get(Files);
				if (!files) throw new KernelError("UNAVAILABLE", "Files are unavailable right now.");
				const { path } = await files.methods.resolve(file);
				await launcher.open(editor, path);
				return { opened: true as const };
			},
		},
	}));
}
