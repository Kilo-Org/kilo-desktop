import { spawn } from "node:child_process";

import { GIT_PROBE_CONFIG_ARGS, gitProbeEnv, hasGitRoot, resolveGitBinary } from "./git-binary";

const STDIN_WRITE_BATCH_SIZE = 500;
const CHECK_IGNORE_TIMEOUT_MS = 5_000;

function runCheckIgnore(
	git: string,
	canonicalRoot: string,
	probes: readonly string[],
): Promise<readonly string[]> {
	return new Promise((resolve) => {
		const child = spawn(git, [...GIT_PROBE_CONFIG_ARGS, "check-ignore", "--stdin", "-z"], {
			cwd: canonicalRoot,
			env: gitProbeEnv(),
			stdio: ["pipe", "pipe", "ignore"],
			windowsHide: true,
		});
		const chunks: Buffer[] = [];
		let settled = false;
		const finish = (matched: readonly string[]) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			resolve(matched);
		};
		const timer = setTimeout(() => {
			child.kill();
			finish([]);
		}, CHECK_IGNORE_TIMEOUT_MS);

		child.stdout.on("data", (chunk: Buffer) => {
			chunks.push(chunk);
		});
		child.on("error", () => finish([]));
		child.on("close", (code) => {
			// git check-ignore exits 0 when one or more paths are ignored, 1 when none are.
			if (code !== 0) {
				finish([]);
				return;
			}
			const output = Buffer.concat(chunks).toString("utf8");
			finish(output.split("\0").filter((entry) => entry.length > 0));
		});
		child.stdin.on("error", () => {
			// Child may close stdin early on error/timeout.
		});

		let offset = 0;
		const writeNextBatch = () => {
			while (!settled && offset < probes.length) {
				const end = Math.min(offset + STDIN_WRITE_BATCH_SIZE, probes.length);
				const payload = `${probes.slice(offset, end).join("\0")}\0`;
				offset = end;
				if (!child.stdin.write(payload)) {
					child.stdin.once("drain", writeNextBatch);
					return;
				}
			}
			if (!settled) {
				child.stdin.end();
			}
		};
		writeNextBatch();
	});
}

/**
 * Returns the subset of workspace-relative `paths` (preserving trailing `/` on
 * directories) that git ignores in `canonicalRoot`. Best-effort: returns `[]`
 * outside git worktree roots or if git is unavailable/times out.
 */
export async function checkGitIgnoredPaths(
	canonicalRoot: string,
	paths: readonly string[],
): Promise<string[]> {
	if (paths.length === 0) return [];
	if (!(await hasGitRoot(canonicalRoot))) return [];
	const git = await resolveGitBinary();
	if (!git) return [];

	const originalByProbe = new Map<string, string>();
	const probes: string[] = [];
	for (const entry of paths) {
		const probe = entry.endsWith("/") ? entry.slice(0, -1) : entry;
		if (!probe) continue;
		originalByProbe.set(probe, entry);
		probes.push(probe);
	}
	if (probes.length === 0) return [];

	const matched = await runCheckIgnore(git, canonicalRoot, probes);
	const ignored: string[] = [];
	for (const item of matched) {
		const normalized = item.replaceAll("\\", "/").replace(/\/+$/u, "");
		const original = originalByProbe.get(normalized);
		if (original) ignored.push(original);
	}
	return ignored;
}
