const trimSeparators = (path: string) => path.replace(/[\\/]+$/u, "");

/** `path` relative to `folder` when it's inside it; otherwise `path` as it is. */
export function relativeTo(folder: string, path: string): string {
	const base = trimSeparators(folder);
	for (const separator of ["/", "\\"]) {
		if (path.startsWith(`${base}${separator}`)) return path.slice(base.length + 1);
	}
	return path;
}

/** A Windows drive (`C:/…`) or UNC (`//server/share/…`) path, once slashed. */
const WINDOWS_PATH = /^(?:[a-z]:\/|\/\/[^/])/iu;

/** A path compared regardless of separator style and (for Windows paths) case. */
const comparable = (path: string) => {
	const slashed = path.replaceAll("\\", "/").replace(/\/+$/u, "");
	return WINDOWS_PATH.test(slashed) ? slashed.toLowerCase() : slashed;
};

/** The folder holding `path`, in a form comparable with other paths' folders. */
export const parentOf = (path: string) => {
	const normalized = comparable(path);
	return normalized.slice(0, normalized.lastIndexOf("/"));
};
