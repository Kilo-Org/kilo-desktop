// The window entry when the Domain Map runs as a local plugin: the app imports
// the default export (docs/plugins/local-plugins.md on the local plugins branch).
import { definePlugin } from "@kilo-desktop/kernel";

import { domainMapWebEntry } from "../web";
import styles from "./styles.css?inline";

const STYLE_ID = "local-plugin-domain-map-styles";

export default definePlugin({
	activate(sdk) {
		if (!document.getElementById(STYLE_ID)) {
			const style = document.createElement("style");
			style.id = STYLE_ID;
			style.textContent = styles;
			document.head.append(style);
		}
		return domainMapWebEntry.activate(sdk);
	},
	deactivate() {
		document.getElementById(STYLE_ID)?.remove();
		return domainMapWebEntry.deactivate?.();
	},
});
