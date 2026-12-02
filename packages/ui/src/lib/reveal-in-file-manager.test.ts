import { describe, expect, it } from "vitest";

import { fileManagerName, revealInFileManagerLabel } from "./reveal-in-file-manager";

describe("revealInFileManagerLabel", () => {
	it.each([
		["MacIntel", "Finder", "Show in Finder"],
		["Win32", "File Explorer", "Show in File Explorer"],
		["Linux x86_64", "File Manager", "Show in File Manager"],
		["", "File Manager", "Show in File Manager"],
	])("uses the native file manager name for %j", (platform, name, label) => {
		expect(fileManagerName(platform)).toBe(name);
		expect(revealInFileManagerLabel(platform)).toBe(label);
	});
});
