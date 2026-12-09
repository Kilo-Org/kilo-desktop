import path from "node:path";

import { stageCelld } from "../src/packaging/staging/stage-celld.js";

const pluginRoot = path.resolve(import.meta.dirname, "..");
const sourceArchivePath = process.env["PAGES_CELLD_ARCHIVE"]?.trim();
const result = await stageCelld({
	resourceRoot: path.join(pluginRoot, "resources/celld"),
	...(sourceArchivePath ? { sourceArchivePath } : {}),
});

if (result.skipped) {
	console.log(`Skipping celld: no pinned binary for ${result.target}.`);
} else {
	console.log(
		result.staged
			? `Staged ${result.artifact.assetName} for ${result.artifact.target}.`
			: `celld for ${result.artifact.target} is already current.`,
	);
}
