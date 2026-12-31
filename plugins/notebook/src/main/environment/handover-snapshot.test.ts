import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import type { NotebookEnvHandoverState } from "../../contracts/index.js";
import { HandoverSnapshotFile, type HandoverSnapshot } from "./handover-snapshot.js";

const FIRST = "2c7f2b1e-7e0a-4c1f-9d57-6a8b2f0c9e11";
const SECOND = "7b0d0d29-91d4-4b5f-9f3c-2b0e3f4a5c6d";
const quiet = { warn: () => {} };

function running(workingDirectory: string, progressMessage: string): NotebookEnvHandoverState {
	return { status: "running", workingDirectory, progressMessage };
}

/** A snapshot file whose writes land in memory, in order. */
function recorded(options: { fail?: () => boolean } = {}) {
	const writes: HandoverSnapshot[] = [];
	const file = new HandoverSnapshotFile({
		path: "/storage/conda-handover.json",
		logger: quiet,
		writeFile: async (_path, content) => {
			if (options.fail?.()) throw new Error("disk full");
			writes.push(JSON.parse(content) as HandoverSnapshot);
		},
	});
	return { file, writes };
}

const directories: string[] = [];

afterEach(async () => {
	vi.useRealTimers();
	await Promise.all(
		directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
	);
});

describe("HandoverSnapshotFile", () => {
	it("replaces a previous launch's snapshot with an empty one", async () => {
		const directory = await mkdtemp(path.join(os.tmpdir(), "notebook-handover-"));
		directories.push(directory);
		const snapshotPath = path.join(directory, "conda-handover.json");
		await writeFile(
			snapshotPath,
			JSON.stringify({ notebooks: { [FIRST]: { status: "error" } }, directories: {} }),
		);

		const file = new HandoverSnapshotFile({ path: snapshotPath, logger: quiet });
		await file.flush();

		expect(JSON.parse(await readFile(snapshotPath, "utf8"))).toEqual({
			notebooks: {},
			directories: {},
		});
		await file.dispose();
	});

	it("folds a burst of progress steps into one write", async () => {
		vi.useFakeTimers();
		const { file, writes } = recorded();
		await vi.advanceTimersByTimeAsync(0);
		await file.flush();
		expect(writes).toEqual([{ notebooks: {}, directories: {} }]);

		for (const step of ["Installing numpy…", "Installing pandas…", "Installing ipykernel…"]) {
			file.set(FIRST, running("/work/a", step));
		}
		await vi.advanceTimersByTimeAsync(249);
		expect(writes).toHaveLength(1);

		await vi.advanceTimersByTimeAsync(1);
		await file.flush();
		expect(writes).toHaveLength(2);
		expect(writes[1]?.notebooks[FIRST]?.progressMessage).toBe("Installing ipykernel…");
		await file.dispose();
	});

	it("reports each directory as its most recently updated connected notebook", async () => {
		const { file, writes } = recorded();
		file.set(FIRST, { status: "error", workingDirectory: "/work/a", error: "POLICY_BLOCKED: x" });
		file.set(SECOND, running("/work/a", "Solving environment…"));
		await file.flush();

		expect(writes.at(-1)?.directories["/work/a"]).toEqual(
			running("/work/a", "Solving environment…"),
		);

		file.set(FIRST, { status: "error", workingDirectory: "/work/a", error: "SOLVE_FAILED: y" });
		await file.flush();
		expect(writes.at(-1)?.directories["/work/a"]?.error).toBe("SOLVE_FAILED: y");
		await file.dispose();
	});

	it("drops a disconnected notebook and the directory only it reported", async () => {
		const { file, writes } = recorded();
		file.set(FIRST, { status: "error", workingDirectory: "/work/a", error: "POLICY_BLOCKED: x" });
		file.set(SECOND, { status: "ready", workingDirectory: "/work/b" });
		await file.flush();

		file.delete(FIRST);
		await file.flush();

		expect(writes.at(-1)).toEqual({
			notebooks: { [SECOND]: { status: "ready", workingDirectory: "/work/b" } },
			directories: { "/work/b": { status: "ready", workingDirectory: "/work/b" } },
		});
		await file.dispose();
	});

	it("leaves an empty snapshot on dispose and ignores later updates", async () => {
		const { file, writes } = recorded();
		file.set(FIRST, running("/work/a", "Installing numpy…"));
		await file.flush();

		await file.dispose();
		file.set(SECOND, running("/work/b", "Installing pandas…"));
		await file.flush();

		expect(writes.at(-1)).toEqual({ notebooks: {}, directories: {} });
		expect(file.snapshot()).toEqual({ notebooks: {}, directories: {} });
	});

	it("keeps writing after a failed write", async () => {
		let failing = true;
		const { file, writes } = recorded({ fail: () => failing });
		file.set(FIRST, running("/work/a", "Installing numpy…"));
		await file.flush();
		expect(writes).toEqual([]);

		failing = false;
		file.set(FIRST, running("/work/a", "Installing pandas…"));
		await file.flush();
		expect(writes.at(-1)?.notebooks[FIRST]?.progressMessage).toBe("Installing pandas…");
		await file.dispose();
	});
});
