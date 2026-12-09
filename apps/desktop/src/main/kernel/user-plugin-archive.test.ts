import { strToU8, zipSync, type Zippable } from "fflate";
import { describe, expect, it } from "vitest";

import { readPluginArchive } from "./user-plugin-archive.js";

const limits = { maxFiles: 10, maxBytes: 1024 };

function zip(files: Record<string, string>): Uint8Array {
	const entries: Zippable = {};
	for (const [name, content] of Object.entries(files)) entries[name] = strToU8(content);
	return zipSync(entries);
}

function names(files: ReadonlyMap<string, Uint8Array>): string[] {
	return [...files.keys()].sort();
}

function withForgedOriginalSize(
	archive: Uint8Array,
	entryName: string,
	forgedSize: number,
): Uint8Array {
	const copy = Uint8Array.from(archive);
	const view = new DataView(copy.buffer, copy.byteOffset, copy.byteLength);
	const nameBytes = strToU8(entryName);
	// Patch uncompressed size in both the local file header (offset +22) and central directory (offset +24).
	for (let i = 0; i <= copy.byteLength - 30; i++) {
		const sig = view.getUint32(i, true);
		if (sig === 0x04034b50) {
			const nameLen = view.getUint16(i + 26, true);
			if (
				nameLen === nameBytes.byteLength &&
				nameBytes.every((b, idx) => copy[i + 30 + idx] === b)
			) {
				view.setUint32(i + 22, forgedSize, true);
			}
		} else if (sig === 0x02014b50) {
			const nameLen = view.getUint16(i + 28, true);
			if (
				nameLen === nameBytes.byteLength &&
				nameBytes.every((b, idx) => copy[i + 46 + idx] === b)
			) {
				view.setUint32(i + 24, forgedSize, true);
			}
		}
	}
	return copy;
}

describe("readPluginArchive", () => {
	it("reads a plugin zipped from inside its folder", async () => {
		const files = await readPluginArchive(
			zip({ "plugin.json": "{}", "dist/web.js": "export default {};" }),
			limits,
		);

		expect(names(files)).toEqual(["dist/web.js", "plugin.json"]);
		expect(new TextDecoder().decode(files.get("dist/web.js"))).toBe("export default {};");
	});

	it("unwraps a plugin zipped as its folder, ignoring macOS metadata", async () => {
		const files = await readPluginArchive(
			zip({
				"right-panel/plugin.json": "{}",
				"right-panel/web.js": "",
				"__MACOSX/right-panel/._web.js": "",
				"right-panel/.DS_Store": "",
			}),
			limits,
		);

		expect(names(files)).toEqual(["plugin.json", "web.js"]);
	});

	it("leaves out folders the scanner ignores", async () => {
		const files = await readPluginArchive(
			zip({ "plugin.json": "{}", "node_modules/dep/index.js": "", ".git/HEAD": "" }),
			limits,
		);

		expect(names(files)).toEqual(["plugin.json"]);
	});

	it("skips ignored entries that hold data, without unpacking them or counting them", async () => {
		// Larger than maxBytes and spanning several read chunks, stored and deflated.
		const filler = new Uint8Array(64 * 1024).map((_, i) => (i * 7919) % 251);
		for (const level of [0, 6] as const) {
			const files = await readPluginArchive(
				zipSync(
					{
						"__MACOSX/._plugin.json": filler,
						"node_modules/dep/index.js": filler,
						".git/objects/pack": filler,
						"plugin.json": strToU8("{}"),
					},
					{ level },
				),
				limits,
			);

			expect(names(files)).toEqual(["plugin.json"]);
		}
	});

	it.each([
		["isn't a zip file", strToU8("not a zip"), /isn't a zip/],
		[
			"has a file named like the folder holding plugin.json",
			zip({ pkg: "", "pkg/plugin.json": "{}" }),
			/plugin\.json/,
		],
		["has no plugin.json", zip({ "web.js": "" }), /plugin\.json/],
		[
			"has entries that escape its folder",
			zip({ "plugin.json": "{}", "../evil.js": "" }),
			/outside/,
		],
		["has absolute entries", zip({ "plugin.json": "{}", "/etc/evil.js": "" }), /outside/],
		["has drive-prefixed entries", zip({ "plugin.json": "{}", "C:\\evil.js": "" }), /outside/],
		[
			"has too many files",
			zip(Object.fromEntries([...Array(12).keys()].map((i) => [`f${i}.js`, ""]))),
			/too large/,
		],
		[
			"has too many ignored entries",
			zip({
				"plugin.json": "{}",
				...Object.fromEntries([...Array(45).keys()].map((i) => [`.ignored-${i}`, ""])),
			}),
			/too large/,
		],
		["unpacks too large", zip({ "plugin.json": "{}", "big.js": "x".repeat(2048) }), /too large/],
		[
			"forges originalSize=0 on a deflate entry that unpacks too large",
			withForgedOriginalSize(
				zipSync({
					"plugin.json": strToU8("{}"),
					"big.js": [strToU8("x".repeat(2048)), { level: 6 }],
				}),
				"big.js",
				0,
			),
			/too large/,
		],
		[
			"forges originalSize=0 on a stored entry that exceeds maxBytes",
			withForgedOriginalSize(
				zipSync({
					"plugin.json": strToU8("{}"),
					"big.js": [strToU8("x".repeat(2048)), { level: 0 }],
				}),
				"big.js",
				0,
			),
			/too large/,
		],
	])("refuses an archive that %s", async (_case, archive, message) => {
		await expect(readPluginArchive(archive, limits)).rejects.toThrow(message);
	});
});
