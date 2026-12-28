/**
 * Refresh the recorded durations CI shards are balanced by.
 *
 *   node scripts/record-test-durations.mjs refresh [runs]
 *     Both files from the latest successful merge-queue runs (default 5), read
 *     from their `test-durations-*` artifacts with `gh`. Merge-queue runs only:
 *     they run every spec and package, and only on reviewed code.
 *
 *   node scripts/record-test-durations.mjs e2e <junit.xml>...
 *     Per-test seconds from Playwright JUnit reports (CI uploads them in the
 *     e2e report artifacts) -> scripts/test-durations/e2e.json
 *
 *   node scripts/record-test-durations.mjs coverage <turbo-run-summary.json>...
 *     Per-package seconds of the `coverage` task from `turbo run coverage
 *     --summarize` (.turbo/runs/*.json) -> scripts/test-durations/coverage.json
 *
 * Several inputs are averaged. Stale data only skews the balance: the planner
 * still places every spec and package (see scripts/shard-plan.mjs).
 *
 * The files are committed rather than cached so that every shard of a run, and
 * a shard re-run later, plans from the same record; shards that disagree would
 * skip tests.
 */
import { execFileSync } from "node:child_process";
import { globSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { discoverSpecFiles } from "../e2e/utils/spec-files.ts";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const OUT_DIR = path.join(import.meta.dirname, "test-durations");

const round = (seconds) => Math.round(seconds * 10) / 10;
const decodeXml = (text) =>
	text
		.replaceAll("&lt;", "<")
		.replaceAll("&gt;", ">")
		.replaceAll("&quot;", '"')
		.replaceAll("&apos;", "'")
		.replaceAll("&amp;", "&");

/** Collects samples per key, then averages them into a key-sorted object. */
function averaged(samples) {
	return Object.fromEntries(
		[...samples]
			.sort(([a], [b]) => (a < b ? -1 : 1))
			.map(([key, values]) => [key, round(values.reduce((a, b) => a + b, 0) / values.length)]),
	);
}

function addSample(samples, key, value) {
	samples.set(key, [...(samples.get(key) ?? []), value]);
}

/** @returns {Record<string, Record<string, number>>} seconds per title, per spec file */
export function e2eDurations(junitReports) {
	const byFile = new Map();
	for (const xml of junitReports) {
		for (const [, attributes] of xml.matchAll(/<testcase\s([^>]*)>/g)) {
			const attribute = (name) => new RegExp(`\\b${name}="([^"]*)"`).exec(attributes)?.[1];
			const [title, file, time] = [attribute("name"), attribute("classname"), attribute("time")];
			if (title === undefined || file === undefined || time === undefined) continue;
			const posixFile = decodeXml(file).replaceAll("\\", "/");
			if (!byFile.has(posixFile)) byFile.set(posixFile, new Map());
			addSample(byFile.get(posixFile), decodeXml(title), Number(time));
		}
	}
	return Object.fromEntries(
		[...byFile]
			.sort(([a], [b]) => (a < b ? -1 : 1))
			.map(([file, samples]) => [file, averaged(samples)]),
	);
}

/** @returns {Record<string, number>} seconds of `task` per package */
export function taskDurations(turboSummaries, task) {
	const samples = new Map();
	for (const summary of turboSummaries) {
		for (const entry of summary.tasks ?? []) {
			if (entry.task !== task || entry.execution?.exitCode !== 0) continue;
			if (entry.cache?.status === "HIT") continue;
			const { startTime, endTime } = entry.execution;
			addSample(samples, entry.package, (endTime - startTime) / 1000);
		}
	}
	return averaged(samples);
}

/**
 * The next record: fresh entries over the previous ones, limited to `ids`.
 *
 * @template T
 * @param {Readonly<Record<string, T>>} previous
 * @param {Readonly<Record<string, T>>} fresh
 * @param {readonly string[]} ids every spec file or package that exists now
 * @returns {Record<string, T>}
 */
export function mergeRecorded(previous, fresh, ids) {
	const merged = { ...previous, ...fresh };
	return Object.fromEntries(
		[...ids]
			.sort()
			.filter((id) => id in merged)
			.map((id) => [id, merged[id]]),
	);
}

function packageNames() {
	return globSync(
		["apps/*", "packages/*", "plugins/*", "examples/*"].map((dir) => `${dir}/package.json`),
		{
			cwd: REPO_ROOT,
		},
	).map((file) => JSON.parse(readFileSync(path.join(REPO_ROOT, file), "utf8")).name);
}

function record(name, fresh) {
	const file = path.join(OUT_DIR, `${name}.json`);
	let previous = {};
	try {
		previous = JSON.parse(readFileSync(file, "utf8"));
	} catch {
		// First recording.
	}
	const ids = name === "e2e" ? discoverSpecFiles(REPO_ROOT) : packageNames();
	const data = mergeRecorded(previous, fresh, ids);
	mkdirSync(OUT_DIR, { recursive: true });
	writeFileSync(file, `${JSON.stringify(data, null, "\t")}\n`);
	const measured = ids.filter((id) => id in fresh).length;
	console.log(
		`Wrote ${path.relative(process.cwd(), file)}: ${measured} measured, ${Object.keys(data).length} recorded`,
	);
}

const recordE2e = (junitReports) => record("e2e", e2eDurations(junitReports));
const recordCoverage = (summaries) =>
	record(
		"coverage",
		taskDurations(
			summaries.map((text) => JSON.parse(text)),
			"coverage",
		),
	);

function refresh(runCount) {
	const gh = (...args) => execFileSync("gh", args, { cwd: REPO_ROOT, encoding: "utf8" });
	const runs = JSON.parse(
		gh(
			...["run", "list", "--workflow", "ci.yml", "--event", "merge_group"],
			...["--status", "success", "--limit", String(runCount), "--json", "databaseId"],
		),
	);
	const downloads = mkdtempSync(path.join(os.tmpdir(), "kilo-test-durations-"));
	try {
		for (const { databaseId } of runs) {
			const id = String(databaseId);
			try {
				gh(
					"run",
					"download",
					id,
					"--pattern",
					"test-durations-*",
					"--dir",
					path.join(downloads, id),
				);
			} catch (error) {
				console.warn(`Skipping run ${id}: ${error.stderr?.trim() || error.message}`);
			}
		}
		const read = (pattern) =>
			globSync(pattern, { cwd: downloads }).map((file) =>
				readFileSync(path.join(downloads, file), "utf8"),
			);
		const junitReports = read("*/test-durations-e2e-*/**/*.xml");
		const summaries = read("*/test-durations-coverage-*/**/*.json");
		if (junitReports.length === 0 && summaries.length === 0) {
			throw new Error(`No test-durations-* artifacts in the last ${runs.length} merge-queue runs`);
		}
		recordE2e(junitReports);
		recordCoverage(summaries);
	} finally {
		rmSync(downloads, { recursive: true, force: true });
	}
}

if (import.meta.main) {
	const [kind, ...inputs] = process.argv.slice(2);
	const contents = () => inputs.map((input) => readFileSync(input, "utf8"));
	if (kind === "refresh") refresh(Number(inputs[0] ?? 5));
	else if (kind === "e2e" && inputs.length > 0) recordE2e(contents());
	else if (kind === "coverage" && inputs.length > 0) recordCoverage(contents());
	else {
		console.error("Usage: record-test-durations.mjs refresh [runs] | <e2e|coverage> <report>...");
		process.exit(2);
	}
}
