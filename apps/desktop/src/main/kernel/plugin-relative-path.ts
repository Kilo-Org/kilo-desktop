import path from "node:path";

/**
 * A path inside a local plugin's folder (from its manifest or its archive) as
 * a normalised `/`-separated relative path, or undefined when it would leave
 * the folder: `..`, absolute, or drive-prefixed (`C:\…`, which `path.resolve`
 * on Windows takes as another drive whatever the folder).
 */
export function pluginRelativePath(entry: string): string | undefined {
	const normalized = path.posix.normalize(entry.replaceAll("\\", "/"));
	if (
		path.posix.isAbsolute(normalized) ||
		/^[A-Za-z]:/.test(normalized) ||
		normalized === ".." ||
		normalized.startsWith("../")
	) {
		return undefined;
	}
	return normalized.replace(/^\.\//, "");
}
