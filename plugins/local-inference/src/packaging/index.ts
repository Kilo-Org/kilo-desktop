import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const require = createRequire(import.meta.url);

// Forge evaluates this module directly in a plain Node subprocess, so it stays
// self-contained: no imports that need TypeScript's source-extension resolution.

export interface LocalInferencePackagingPlan {
	readonly extraResources: readonly string[];
}

export interface LocalInferencePackagingOptions {
	readonly pluginRoot?: string;
	readonly exists?: (filePath: string) => boolean;
}

function resolvePluginRoot(): string {
	return path.dirname(require.resolve("@kilo-desktop/plugin-local-inference/plugin.json"));
}

/**
 * Describes and validates the local-inference resources the Electron host must
 * copy outside ASAR: the Kilo plugin the Kilo server loads by file path. The
 * layout stays owned by this plugin; Forge only consumes the resource list.
 */
export function createLocalInferencePackagingPlan(
	options: LocalInferencePackagingOptions = {},
): LocalInferencePackagingPlan {
	const pluginRoot = options.pluginRoot ?? resolvePluginRoot();
	const exists = options.exists ?? existsSync;
	const stagedKiloPlugin = path.join(pluginRoot, "resources/local-inference-kilo-plugin");
	const requiredAsset = path.join(stagedKiloPlugin, "index.js");
	if (!exists(requiredAsset)) {
		throw new Error(
			`Staged local-inference asset is missing: ${requiredAsset}. Run the local-inference plugin's prepare-assets script.`,
		);
	}
	return { extraResources: [stagedKiloPlugin] };
}
