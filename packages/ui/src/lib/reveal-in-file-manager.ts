const isMac = (platform: string) => /Mac|iPhone|iPad/i.test(platform);
const isWindows = (platform: string) => /Win/i.test(platform);
const currentPlatform = () => globalThis.navigator?.platform ?? "";

/** Label for a "reveal this file in the OS file manager" action. */
export function revealInFileManagerLabel(platform = currentPlatform()): string {
	if (isMac(platform)) return "Show in Finder";
	if (isWindows(platform)) return "Show in File Explorer";
	return "Show in File Manager";
}

/** The OS file manager's name, as an "open in" menu lists it (t3code's wording). */
export function fileManagerName(platform = currentPlatform()): string {
	if (isMac(platform)) return "Finder";
	if (isWindows(platform)) return "File Explorer";
	return "Files";
}

/** VS Code's wording for revealing a file in the OS (its `revealFileInOS` command). */
export function revealInOsLabel(platform = currentPlatform()): string {
	if (isMac(platform)) return "Reveal in Finder";
	if (isWindows(platform)) return "Reveal in File Explorer";
	return "Open Containing Folder";
}
