import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const require = createRequire(import.meta.url);

// Forge evaluates this exported module directly in a plain Node subprocess.
// Keep its target layout self-contained so config loading does not depend on
// TypeScript's source-extension resolution before Vite has started.
const CELLD_EXECUTABLES = new Map([
	["darwin-arm64", "celld"],
	["linux-x64", "celld"],
	["linux-arm64", "celld"],
]);

export interface PagesPackagingPlan {
	readonly extraResources: readonly string[];
}

export interface PagesPackagingOptions {
	readonly pluginRoot?: string;
	readonly platform?: NodeJS.Platform;
	readonly arch?: NodeJS.Architecture;
	readonly exists?: (filePath: string) => boolean;
}

function resolvePluginRoot(): string {
	return path.dirname(require.resolve("@kilo-desktop/plugin-pages/plugin.json"));
}

/**
 * Describes and validates the Pages resources the Electron host must copy
 * outside ASAR on supported targets (`darwin-arm64`, `linux-x64`,
 * `linux-arm64`). Unsupported targets return an empty plan so packaging still
 * succeeds and `kilo.pages` reports Pages as unavailable at runtime.
 */
export function createPagesPackagingPlan(options: PagesPackagingOptions = {}): PagesPackagingPlan {
	const pluginRoot = options.pluginRoot ?? resolvePluginRoot();
	const exists = options.exists ?? existsSync;
	const platform = options.platform ?? process.platform;
	const arch = options.arch ?? process.arch;
	const target = `${platform}-${arch}`;
	const celldExecutable = CELLD_EXECUTABLES.get(target);
	if (!celldExecutable) {
		return { extraResources: [] };
	}

	const stagedPagesServer = path.join(pluginRoot, "resources/pages-server");
	const stagedCelld = path.join(pluginRoot, "resources/celld");
	const requiredAssets = [
		path.join(stagedPagesServer, "build-receipt.json"),
		path.join(stagedPagesServer, "staged.json"),
		path.join(stagedCelld, target, celldExecutable),
		path.join(stagedCelld, target, "staged.json"),
	];

	for (const requiredAsset of requiredAssets) {
		if (!exists(requiredAsset)) {
			throw new Error(
				`Staged Pages asset is missing: ${requiredAsset}. Run the pages plugin's prepare-assets script.`,
			);
		}
	}

	return {
		extraResources: [stagedPagesServer, stagedCelld],
	};
}
