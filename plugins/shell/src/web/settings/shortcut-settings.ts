import { KernelCommand, type PluginSdk } from "@kilo-desktop/kernel";

import { Setting, ShortcutsPanel } from "../../contracts";

const SHORTCUTS_SECTION = "kilo.shell/keyboard-shortcuts";

/** The `kilo.shell/setting` id for a command's row on the Shortcuts page. */
export function shortcutSettingId(commandKey: string): string {
	return `shortcut.${commandKey.replace("/", ":")}`;
}

export function shortcutSettingKey(commandKey: string): string {
	return `kilo.shell/${shortcutSettingId(commandKey)}`;
}

/**
 * One searchable setting per command with a shortcut, so searching "new tab"
 * finds its row on the Shortcuts page. Commands come and go with plugins and
 * context, so the entries follow the visible commands at runtime. Commands
 * claimed by a `kilo.shell/shortcuts-panel` are omitted because Shortcuts
 * leaves them out of its list.
 */
export function registerShortcutSettings(sdk: PluginSdk): void {
	const added = new Map<string, { readonly remove: () => void }>();
	const sync = () => {
		const claimed = new Set(
			sdk.extensions.list(ShortcutsPanel).flatMap((panel) => panel.metadata.commands),
		);
		const commands = sdk.extensions
			.list(KernelCommand)
			.filter((command) => command.metadata.keybinding !== undefined && !claimed.has(command.key));
		const wanted = new Set<string>(commands.map((command) => command.key));
		for (const [key, handle] of added) {
			if (wanted.has(key)) continue;
			handle.remove();
			added.delete(key);
		}
		for (const command of commands) {
			if (added.has(command.key)) continue;
			added.set(
				command.key,
				sdk.extensions.add(Setting, {
					id: shortcutSettingId(command.key),
					title: command.metadata.title,
					section: SHORTCUTS_SECTION,
					keywords: ["shortcut", "keybinding", "keys", command.metadata.category ?? ""].filter(
						Boolean,
					),
					secondary: true,
				}),
			);
		}
	};
	sync();
	sdk.extensions.subscribe(KernelCommand, sync);
	sdk.extensions.subscribe(ShortcutsPanel, sync);
	sdk.onDispose(sdk.context.subscribe(sync));
}
