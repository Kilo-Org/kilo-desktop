import { definePlugin } from "@kilo-desktop/kernel";

import { workSessionDesktopWebEntry } from "../../src/web/index";
import { DESKTOP_PLUGIN_ID } from "./contracts";

const STYLESHEET_ATTR = "data-kilo-user-plugin-css";
const STYLESHEET_FILE = "./web.css";

/**
 * Window entry for the standalone `anaconda.work-session-desktop` user plugin.
 * Loads the plugin's own utility stylesheet (so classes unused by the host app
 * still apply) before delegating to the shared web entry.
 */
export default definePlugin({
	register(sdk) {
		const href = new URL(STYLESHEET_FILE, import.meta.url).href;
		let link = document.head.querySelector<HTMLLinkElement>(
			`link[${STYLESHEET_ATTR}="${DESKTOP_PLUGIN_ID}"]`,
		);
		if (!link) {
			link = document.createElement("link");
			link.rel = "stylesheet";
			link.href = href;
			link.setAttribute(STYLESHEET_ATTR, DESKTOP_PLUGIN_ID);
			document.head.append(link);
			const attached = link;
			sdk.onDispose(() => attached.remove());
		}

		return workSessionDesktopWebEntry.register(sdk);
	},
});
