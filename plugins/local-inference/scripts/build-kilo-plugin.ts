import path from "node:path";

import { build } from "vite";

const pluginRoot = path.resolve(import.meta.dirname, "..");

await build({
	configFile: false,
	build: {
		lib: {
			entry: path.join(pluginRoot, "src/kilo-plugin/index.ts"),
			formats: ["es"],
			fileName: () => "index.js",
		},
		// Packaged, every plugin's `resources/<folder>` lands side by side in the
		// app's resources, so the folder name must not repeat kilo.notebook's.
		outDir: path.join(pluginRoot, "resources/local-inference-kilo-plugin"),
		emptyOutDir: true,
		minify: false,
		// Read by the desktop packager to write the app's third-party notices.
		license: { fileName: ".vite/licenses.json" },
		rollupOptions: {
			external: [/^node:/],
		},
		target: "es2023",
	},
	logLevel: "info",
});
