import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { discoverSpecFiles } from "./spec-files.ts";

/**
 * Which spec files load a given `e2e/` file, for PR selection
 * (e2e/scripts/select-pr-e2e.ts).
 *
 * Follows relative imports, type-only ones included, from each spec down to
 * the page objects, fixtures and test data it loads. It answers only when the
 * graph proves it: a file the global setup or the Playwright config loads, one
 * that no longer exists, and one that nothing imports (data read from disk, a
 * manifest, vendored code) all return undefined, and the caller must then run
 * the whole suite. Node built-ins only, so it runs before `pnpm install`.
 */
const SUITE_ROOTS = ["e2e/global-setup.ts", "e2e/playwright.config.ts"];
const RELATIVE_IMPORT = /(?:from|import)\s*\(?\s*["'](\.{1,2}\/[^"']+)["']/g;

export function createSpecImportGraph(
	repoRoot: string,
): (file: string) => readonly string[] | undefined {
	const imports = new Map<string, readonly string[]>();
	const specs = discoverSpecFiles(repoRoot).map((spec) => ({
		spec,
		loads: reachableFrom([spec], (file) => importsOf(repoRoot, file, imports)),
	}));
	const suite = reachableFrom(SUITE_ROOTS, (file) => importsOf(repoRoot, file, imports));

	return (file) => {
		if (suite.has(file) || !existsSync(path.join(repoRoot, file))) return undefined;
		const loadedBy = specs.filter(({ loads }) => loads.has(file)).map(({ spec }) => spec);
		return loadedBy.length > 0 ? loadedBy : undefined;
	};
}

function reachableFrom(
	roots: readonly string[],
	importsOfFile: (file: string) => readonly string[],
): ReadonlySet<string> {
	const reached = new Set(roots);
	// A Set iterates over entries added during the loop, so this walks the graph.
	for (const file of reached) for (const imported of importsOfFile(file)) reached.add(imported);
	return reached;
}

function importsOf(
	repoRoot: string,
	file: string,
	cache: Map<string, readonly string[]>,
): readonly string[] {
	const cached = cache.get(file);
	if (cached) return cached;
	const source = file.endsWith(".ts") ? readFileSync(path.join(repoRoot, file), "utf8") : "";
	const found = [...source.matchAll(RELATIVE_IMPORT)].flatMap(([, specifier]) => {
		const target = path.posix.join(path.posix.dirname(file), specifier ?? "");
		// Sources import each other as `.js`, the scripts as `.ts`.
		const resolved = [target.replace(/\.js$/, ".ts"), target].find((candidate) =>
			existsSync(path.join(repoRoot, candidate)),
		);
		return resolved ? [resolved] : [];
	});
	cache.set(file, found);
	return found;
}
