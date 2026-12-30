import { z } from "zod";

import { defineDomainObject, method } from "@kilo-desktop/kernel";

import { fileInputSchema } from "@kilo-desktop/plugin-work-sessions/contracts";

export const EXTERNAL_EDITORS = [
	{ id: "cursor", label: "Cursor", commands: ["cursor"] },
	{ id: "trae", label: "Trae", commands: ["trae"] },
	{ id: "kiro", label: "Kiro", commands: ["kiro"], baseArgs: ["ide"] },
	{ id: "vscode", label: "VS Code", commands: ["code"] },
	{ id: "vscode-insiders", label: "VS Code Insiders", commands: ["code-insiders"] },
	{ id: "vscodium", label: "VSCodium", commands: ["codium"] },
	{ id: "zed", label: "Zed", commands: ["zed", "zeditor"] },
	{ id: "antigravity", label: "Antigravity", commands: ["agy"] },
	{ id: "idea", label: "IntelliJ IDEA", commands: ["idea"] },
	{ id: "aqua", label: "Aqua", commands: ["aqua"] },
	{ id: "clion", label: "CLion", commands: ["clion"] },
	{ id: "datagrip", label: "DataGrip", commands: ["datagrip"] },
	{ id: "dataspell", label: "DataSpell", commands: ["dataspell"] },
	{ id: "goland", label: "GoLand", commands: ["goland"] },
	{ id: "phpstorm", label: "PhpStorm", commands: ["phpstorm"] },
	{ id: "pycharm", label: "PyCharm", commands: ["pycharm"] },
	{ id: "rider", label: "Rider", commands: ["rider"] },
	{ id: "rubymine", label: "RubyMine", commands: ["rubymine"] },
	{ id: "rustrover", label: "RustRover", commands: ["rustrover"] },
	{ id: "webstorm", label: "WebStorm", commands: ["webstorm"] },
] as const;

export const externalEditorIdSchema = z.enum(EXTERNAL_EDITORS.map(({ id }) => id));
export type ExternalEditorId = z.infer<typeof externalEditorIdSchema>;

/** The code editors installed on this computer, and opening a workspace's files and folders in them. */
export const ExternalEditors = defineDomainObject({
	id: "kilo.files/external-editors",
	home: "main",
	description: "The code editors installed on this computer, and opening files in them.",
	state: z.object({}),
	methods: {
		/** The installed editors, found on the PATH or where each platform installs them. */
		list: method(z.undefined(), z.object({ editors: z.array(externalEditorIdSchema) })),
		/** Opens a file or folder inside a workspace folder in an installed editor. */
		open: method(
			fileInputSchema.extend({ editor: externalEditorIdSchema }),
			z.object({ opened: z.literal(true) }),
		),
	},
});
