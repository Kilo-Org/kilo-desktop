import path from "node:path";

import { getCelldArtifact } from "../src/packaging/artifacts.js";
import { stagePagesServer } from "../src/packaging/staging/stage-pages-server.js";

const pluginRoot = path.resolve(import.meta.dirname, "..");
if (!getCelldArtifact()) {
	console.log(
		`Skipping Pages server bundle: no pinned celld binary for ${process.platform}-${process.arch}.`,
	);
} else {
	const sourceArchivePath = process.env["PAGES_SERVER_ARCHIVE_PATH"]?.trim();
	const result = await stagePagesServer({
		destinationDirectory: path.join(pluginRoot, "resources/pages-server"),
		...(sourceArchivePath ? { sourceArchivePath } : {}),
	});

	console.log(
		result.staged
			? `Staged Pages server bundle: ${result.destinationDirectory}`
			: `Pages server bundle is already current: ${result.destinationDirectory}`,
	);
}
