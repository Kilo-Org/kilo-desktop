/** Name of the OS file manager for the current platform. */
export function fileManagerName(platform = globalThis.navigator?.platform ?? ""): string {
	if (/Mac|iPhone|iPad/i.test(platform)) return "Finder";
	if (/Win/i.test(platform)) return "File Explorer";
	return "File Manager";
}

/** Label for a "reveal this file in the OS file manager" action. */
export function revealInFileManagerLabel(platform = globalThis.navigator?.platform ?? ""): string {
	return `Show in ${fileManagerName(platform)}`;
}
