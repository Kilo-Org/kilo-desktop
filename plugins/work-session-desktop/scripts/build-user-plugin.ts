/**
 * Builds the standalone `anaconda.work-session-desktop` user plugin (docs/plugins/user-plugins.md):
 *   dist/user-plugin/                             unpacked plugin folder (plugin.json + web.js + web.css)
 *   dist/anaconda-work-session-desktop-plugin.zip zip archive ready for Settings -> Plugins -> Import from zip
 *
 * The bundled plugin (`kilo.work-session-desktop`) stays untouched; this build
 * rewrites the manifest to the non-reserved `anaconda.work-session-desktop` id,
 * drops the `work-session-desktop` feature-flag gate (enabling the plugin in
 * Settings -> Plugins is the switch), keeps the host's shared modules external,
 * and compiles a utilities-only `web.css` for classes the host app may not ship.
 */
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { crc32, deflateRawSync } from "node:zlib";

import tailwindcss from "@tailwindcss/vite";
import { build, type Plugin } from "vite";

import { DESKTOP_PLUGIN_ID } from "./user-plugin/contracts.js";

const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outDir = path.join(pluginRoot, "dist/user-plugin");
const zipPath = path.join(pluginRoot, "dist/anaconda-work-session-desktop-plugin.zip");

/** Mirrors `apps/web/plugin-shared-modules.ts` (`SHARED_MODULES`). */
export const WEB_SHARED = [
	"react",
	"react/jsx-runtime",
	"react-dom",
	"react-dom/client",
	"zod",
	"@kilo-desktop/kernel",
	"@kilo-desktop/kernel/web",
	"@kilo-desktop/ui/lib/utils",
	...[
		"alert",
		"badge",
		"button",
		"card",
		"checkbox",
		"empty",
		"field",
		"input",
		"item",
		"kbd",
		"label",
		"scroll-area",
		"select",
		"separator",
		"skeleton",
		"spinner",
		"switch",
		"tabs",
		"textarea",
		"tooltip",
	].map((component) => `@kilo-desktop/ui/components/${component}`),
];

/** Redirects `src/contracts` imports to the user-plugin id constants (`anaconda.work-session-desktop`). */
function aliasUserPluginContracts(): Plugin {
	const bundledContractsDir = path.join(pluginRoot, "src/contracts");
	const bundledContractsEntry = path.join(bundledContractsDir, "index.ts");
	const userContractsEntry = path.join(pluginRoot, "scripts/user-plugin/contracts.ts");
	return {
		name: "alias-user-plugin-contracts",
		enforce: "pre",
		resolveId(source, importer) {
			if (!importer || !source.startsWith(".")) return null;
			const resolved = path.resolve(path.dirname(importer), source);
			if (resolved === bundledContractsDir || resolved === bundledContractsEntry) {
				return userContractsEntry;
			}
			return null;
		},
	};
}

interface ManifestWhen {
	all?: string[];
	any?: string[];
	none?: string[];
}

function stripFlagCondition(
	when: ManifestWhen | undefined,
	flagKey: string,
): ManifestWhen | undefined {
	if (!when) return undefined;
	const next: ManifestWhen = { ...when };
	if (next.all) {
		const filtered = next.all.filter((key) => key !== flagKey);
		if (filtered.length > 0) next.all = filtered;
		else delete next.all;
	}
	if (next.any) {
		const filtered = next.any.filter((key) => key !== flagKey);
		if (filtered.length > 0) next.any = filtered;
		else delete next.any;
	}
	if (next.none) {
		const filtered = next.none.filter((key) => key !== flagKey);
		if (filtered.length > 0) next.none = filtered;
		else delete next.none;
	}
	return Object.keys(next).length > 0 ? next : undefined;
}

/** Transforms the bundled `kilo.work-session-desktop` manifest into the standalone user plugin manifest. */
export function buildUserPluginManifest(
	source: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
	const manifest = structuredClone(source) as Record<string, unknown>;
	manifest["id"] = DESKTOP_PLUGIN_ID;
	manifest["engines"] = { "kilo-desktop": "^1.0" };
	manifest["web"] = "./web.js";

	const contributes = manifest["contributes"] as
		| { extensions?: Record<string, Array<Record<string, unknown>>> }
		| undefined;
	const extensions = contributes?.extensions;
	if (extensions) {
		const flagKey = "kernel/flag:work-session-desktop";
		delete extensions["kernel/flag"];

		for (const entries of Object.values(extensions)) {
			for (const entry of entries) {
				const nextWhen = stripFlagCondition(entry["when"] as ManifestWhen | undefined, flagKey);
				if (nextWhen) entry["when"] = nextWhen;
				else delete entry["when"];
			}
		}
	}

	return manifest;
}

/** Minimal deterministic ZIP writer (deflate, UTF-8 names) with no external dependencies. */
export function createZip(
	entries: readonly { readonly name: string; readonly data: Uint8Array }[],
): Buffer {
	const locals: Buffer[] = [];
	const centrals: Buffer[] = [];
	let offset = 0;

	for (const entry of entries) {
		const nameBytes = Buffer.from(entry.name, "utf8");
		const uncompressed = Buffer.from(entry.data);
		const compressed = deflateRawSync(uncompressed, { level: 9 });
		const checksum = crc32(uncompressed);

		const local = Buffer.alloc(30);
		local.writeUInt32LE(0x04034b50, 0);
		local.writeUInt16LE(20, 4);
		local.writeUInt16LE(0x0800, 6);
		local.writeUInt16LE(8, 8);
		local.writeUInt32LE(checksum >>> 0, 14);
		local.writeUInt32LE(compressed.byteLength, 18);
		local.writeUInt32LE(uncompressed.byteLength, 22);
		local.writeUInt16LE(nameBytes.byteLength, 26);
		locals.push(local, nameBytes, compressed);

		const central = Buffer.alloc(46);
		central.writeUInt32LE(0x02014b50, 0);
		central.writeUInt16LE(20, 4);
		central.writeUInt16LE(20, 6);
		central.writeUInt16LE(0x0800, 8);
		central.writeUInt16LE(8, 10);
		central.writeUInt32LE(checksum >>> 0, 16);
		central.writeUInt32LE(compressed.byteLength, 20);
		central.writeUInt32LE(uncompressed.byteLength, 24);
		central.writeUInt16LE(nameBytes.byteLength, 28);
		central.writeUInt32LE(offset, 42);
		centrals.push(central, nameBytes);

		offset += local.byteLength + nameBytes.byteLength + compressed.byteLength;
	}

	const centralDirectory = Buffer.concat(centrals);
	const eocd = Buffer.alloc(22);
	eocd.writeUInt32LE(0x06054b50, 0);
	eocd.writeUInt16LE(entries.length, 8);
	eocd.writeUInt16LE(entries.length, 10);
	eocd.writeUInt32LE(centralDirectory.byteLength, 12);
	eocd.writeUInt32LE(offset, 16);

	return Buffer.concat([...locals, centralDirectory, eocd]);
}

export async function buildUserPlugin(): Promise<{
	readonly outDir: string;
	readonly zipPath: string;
	readonly zipBytes: number;
}> {
	await rm(outDir, { recursive: true, force: true });
	await mkdir(outDir, { recursive: true });

	// 1. web.js
	await build({
		configFile: false,
		mode: "production",
		logLevel: "warn",
		plugins: [aliasUserPluginContracts()],
		resolve: {
			alias: {
				"@kilo-desktop/plugin-work-sessions/contracts": path.join(
					pluginRoot,
					"scripts/user-plugin/work-sessions-contracts.ts",
				),
				"@kilo-desktop/ui/components/pane-tabs": path.join(
					pluginRoot,
					"scripts/user-plugin/pane-tabs.tsx",
				),
			},
		},
		oxc: { jsx: { runtime: "automatic", development: false } },
		build: {
			outDir,
			emptyOutDir: false,
			minify: false,
			lib: {
				entry: path.join(pluginRoot, "scripts/user-plugin/web.ts"),
				formats: ["es"],
				fileName: () => "web.js",
			},
			rollupOptions: {
				external: WEB_SHARED,
			},
		},
	});

	// 2. web.css (utilities-only Tailwind sheet scanned from src/web)
	await build({
		configFile: false,
		mode: "production",
		logLevel: "warn",
		plugins: [tailwindcss()],
		build: {
			outDir,
			emptyOutDir: false,
			cssMinify: false,
			rollupOptions: {
				input: path.join(pluginRoot, "scripts/user-plugin/styles.css"),
				output: {
					assetFileNames: () => "web.css",
				},
			},
		},
	});

	// 3. plugin.json
	const bundledManifest = JSON.parse(
		await readFile(path.join(pluginRoot, "plugin.json"), "utf8"),
	) as Record<string, unknown>;
	const userManifest = `${JSON.stringify(buildUserPluginManifest(bundledManifest), null, "\t")}\n`;
	await writeFile(path.join(outDir, "plugin.json"), userManifest);

	// 4. Folder-wrapped zip ready for Settings -> Plugins -> Import from zip
	const files = ["plugin.json", "web.js", "web.css"] as const;
	const entries = await Promise.all(
		files.map(async (file) => ({
			name: `${DESKTOP_PLUGIN_ID}/${file}`,
			data: await readFile(path.join(outDir, file)),
		})),
	);
	const zip = createZip(entries);
	await writeFile(zipPath, zip);

	return { outDir, zipPath, zipBytes: zip.byteLength };
}

const isEntrypoint =
	process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isEntrypoint) {
	const result = await buildUserPlugin();
	console.log(
		`Built user plugin ${DESKTOP_PLUGIN_ID} -> ${path.relative(pluginRoot, result.zipPath)} (${(result.zipBytes / 1024).toFixed(1)} KiB)`,
	);
}
