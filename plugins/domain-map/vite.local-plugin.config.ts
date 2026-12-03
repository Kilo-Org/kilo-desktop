import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

/**
 * Builds the Domain Map as a local plugin for builds of the app that load
 * them (the local plugins branch's docs/plugins/local-plugins.md):
 * `dist/local-plugin/` holds `web.js` and a `plugin.json` pointing at it, to
 * copy into the app's local plugins folder or zip and import from Settings →
 * Plugins (`build:local-plugin` does both the build and the zip).
 *
 * The app's shared modules stay external, kilo.shell's points are referenced
 * by id, and everything else is bundled: phoria2, lucide icons, the design
 * system hooks the app doesn't share, React Compiler's runtime (as an ES
 * module over the app's React) and the Tailwind utilities the components use.
 */
const root = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.join(root, "dist/local-plugin");

/**
 * Local plugins can't use the `kilo.` publisher (it is reserved for plugins
 * that ship with the app), so the local build has an id of its own.
 */
export const LOCAL_PLUGIN_ID = "labs.domain-map";

/**
 * Specifiers the app provides to local plugins' window code, exactly as its
 * import map lists them (apps/web/plugin-shared-modules.ts on the local
 * plugins branch). Anything else must be bundled: a specifier left external
 * that the map doesn't list fails to load at runtime.
 */
export const SHARED = [
	"react",
	"react/jsx-runtime",
	"react-dom",
	"react-dom/client",
	"zod",
	"@kilo-desktop/kernel",
	"@kilo-desktop/kernel/web",
	"@kilo-desktop/ui/lib/utils",
	...[
		"alert",
		"badge",
		"button",
		"card",
		"checkbox",
		"empty",
		"field",
		"input",
		"item",
		"kbd",
		"label",
		"scroll-area",
		"select",
		"separator",
		"skeleton",
		"spinner",
		"switch",
		"tabs",
		"textarea",
		"tooltip",
	].map((component) => `@kilo-desktop/ui/components/${component}`),
];

/**
 * Writes the local plugin's manifest next to the bundle: its own id, the
 * plugin API it needs, and its entry. The `developer` flag gate is dropped,
 * since installing and enabling a local plugin is already an explicit choice.
 */
function localPluginManifest(): Plugin {
	return {
		name: "local-plugin-manifest",
		generateBundle() {
			const parsed: unknown = JSON.parse(readFileSync(path.join(root, "plugin.json"), "utf8"));
			if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
				throw new Error("Expected plugin.json to be a JSON object.");
			}
			const { when: _when, ...manifest } = parsed as Record<string, unknown>;
			this.emitFile({
				type: "asset",
				fileName: "plugin.json",
				source: `${JSON.stringify(
					{
						...manifest,
						id: LOCAL_PLUGIN_ID,
						engines: { "kilo-desktop": "^1.0" },
						web: "./web.js",
					},
					null,
					"\t",
				)}\n`,
			});
		},
	};
}

export default defineConfig({
	plugins: [react({ compiler: true }), tailwindcss(), localPluginManifest()],
	resolve: {
		alias: {
			"@kilo-desktop/plugin-shell/contracts": path.join(root, "src/local-plugin/shell-points.ts"),
			"react/compiler-runtime": path.join(root, "src/local-plugin/compiler-runtime.ts"),
		},
	},
	define: { "process.env.NODE_ENV": JSON.stringify("production") },
	build: {
		outDir,
		emptyOutDir: true,
		minify: false,
		lib: {
			entry: path.join(root, "src/local-plugin/web.ts"),
			formats: ["es"],
			fileName: () => "web.js",
		},
		rollupOptions: { external: SHARED },
	},
});
