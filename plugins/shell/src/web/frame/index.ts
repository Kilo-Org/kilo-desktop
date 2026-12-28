import { createElement } from "react";

import {
	KernelCommand,
	KernelOs,
	KernelRoot,
	KernelWindows,
	type PluginSdk,
} from "@kilo-desktop/kernel";

import { DOCUMENTATION_URL } from "../documentation";
import { startAppMenu } from "./app-menu";
import { connectWindowNavigation, routeDeepLinks, routerGo } from "./navigation";
import { createShellRouter } from "./router";
import { ShellRoot } from "./ShellRoot";
import { startThemeRuntime } from "./theme-runtime";
import { createShellUiState, type ShellUiState } from "./ui-state";

/**
 * The frame area. Every window gets the theme runtime (`kilo.shell/theme`) and
 * its native app menu. In the main window the frame owns that menu, the
 * navigation bridge and deep links; a secondary window has no frame, so its
 * `close-window` command owns the menu.
 */
export function activateFrame(sdk: PluginSdk): void {
	startThemeRuntime(sdk);
	const secondary = Boolean(sdk.context.get("kernel/secondaryWindow"));

	// Bound only in secondary windows (its `when`); there ⌘W closes the window itself.
	sdk.extensions.implementWith(KernelCommand, "close-window", (ctx) => {
		if (secondary) startAppMenu(ctx);
		return () => {
			if (!ctx.windowId) return;
			return ctx.domainObjects.get(KernelWindows)?.methods.close({ windowId: ctx.windowId });
		};
	});
	sdk.extensions.implement(KernelCommand, "open-documentation", () =>
		sdk.domainObjects.get(KernelOs)?.methods.openExternal({ url: DOCUMENTATION_URL }),
	);

	if (secondary) return;

	const router = createShellRouter();
	const ui = createShellUiState();
	const go = routerGo(router);
	publishTakeoverShown(sdk, ui);
	sdk.extensions.implementWith(KernelRoot, "frame", (ctx) => {
		startAppMenu(ctx);
		connectWindowNavigation(ctx, router, ui);
		routeDeepLinks(ctx, go);
		return function ShellFrame() {
			return createElement(ShellRoot, { router, ui });
		};
	});

	sdk.extensions.implement(KernelCommand, "open-settings", () => go("/settings"));
	sdk.extensions.implement(KernelCommand, "go-home", () => go("/"));
	sdk.extensions.implement(KernelCommand, "toggle-sidebar", () => ui.toggleSidebar());
	sdk.extensions.implement(KernelCommand, "command-palette", () =>
		ui.setPaletteOpen(!ui.isPaletteOpen()),
	);
	sdk.extensions.implement(KernelCommand, "show-shortcuts", () =>
		ui.setShortcutsOpen(!ui.isShortcutsOpen()),
	);
}

/** Keeps `kilo.shell/takeoverShown` true while a take-over covers this window. */
function publishTakeoverShown(sdk: PluginSdk, ui: ShellUiState): void {
	let shown = false;
	const publish = () => {
		const next = ui.takeover() !== null;
		if (next === shown) return;
		shown = next;
		sdk.context.set("takeoverShown", next);
	};
	sdk.onDispose(ui.subscribe(publish));
}
