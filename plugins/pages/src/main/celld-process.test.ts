import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it, vi } from "vitest";

import { CelldProcess } from "./celld-process.js";
import { allocateLoopbackPort } from "./ports.js";

const FAKE_CELLD = fileURLToPath(new URL("../test/fake-celld.mjs", import.meta.url));
const logger = { debug: () => {}, warn: () => {} };

const processes: CelldProcess[] = [];
const dirs: string[] = [];

afterEach(async () => {
	await Promise.all(processes.splice(0).map((proc) => proc.stop()));
	await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function tempDir() {
	const dir = await mkdtemp(path.join(os.tmpdir(), "pages-celld-"));
	dirs.push(dir);
	return dir;
}

describe("CelldProcess", () => {
	it("starts celld dev on loopback and stops it cleanly", async () => {
		const port = await allocateLoopbackPort();
		const serverDir = await tempDir();
		const proc = new CelldProcess({
			executable: process.execPath,
			executableArgs: [FAKE_CELLD],
			serverDir,
			port,
			logger,
			readyTimeoutMs: 5_000,
		});
		processes.push(proc);

		await proc.start();
		expect(proc.running).toBe(true);
		const body = (await (await fetch(`http://127.0.0.1:${port}/`)).json()) as {
			args: string[];
		};
		expect(body.args).toEqual([
			"dev",
			serverDir,
			"--host",
			"127.0.0.1",
			"--port",
			String(port),
			"--no-watch",
		]);

		await proc.stop();
		expect(proc.running).toBe(false);
		await expect(fetch(`http://127.0.0.1:${port}/`)).rejects.toThrow();
	});

	it("fails when the child exits before answering, times out, or is cancelled", async () => {
		const serverDir = await tempDir();
		const crashPort = await allocateLoopbackPort();
		const crashing = new CelldProcess({
			executable: process.execPath,
			executableArgs: [FAKE_CELLD],
			serverDir,
			port: crashPort,
			logger,
			env: { ...process.env, FAKE_CELLD_MODE: "crash" },
		});
		processes.push(crashing);
		await expect(crashing.start()).rejects.toThrow(/exited before it answered/);

		const slowPort = await allocateLoopbackPort();
		const slow = new CelldProcess({
			executable: process.execPath,
			executableArgs: [FAKE_CELLD],
			serverDir,
			port: slowPort,
			logger,
			readyTimeoutMs: 150,
			env: { ...process.env, FAKE_CELLD_MODE: "slow" },
		});
		processes.push(slow);
		await expect(slow.start()).rejects.toThrow(/did not answer in time/);

		const controller = new AbortController();
		controller.abort();
		const cancelled = new CelldProcess({
			executable: process.execPath,
			executableArgs: [FAKE_CELLD],
			serverDir,
			port: await allocateLoopbackPort(),
			logger,
			env: { ...process.env, FAKE_CELLD_MODE: "slow" },
		});
		processes.push(cancelled);
		await expect(cancelled.start(controller.signal)).rejects.toThrow(/cancelled/);
	});

	it("reports an unexpected exit after startup and escalates to SIGKILL for stubborn processes", async () => {
		const serverDir = await tempDir();
		const onUnexpectedExit = vi.fn();
		const exiting = new CelldProcess({
			executable: process.execPath,
			executableArgs: [FAKE_CELLD],
			serverDir,
			port: await allocateLoopbackPort(),
			logger,
			onUnexpectedExit,
			env: { ...process.env, FAKE_CELLD_MODE: "exit-later" },
		});
		processes.push(exiting);
		await exiting.start();
		await expect.poll(() => onUnexpectedExit.mock.calls.length, { timeout: 5_000 }).toBe(1);

		const stubborn = new CelldProcess({
			executable: process.execPath,
			executableArgs: [FAKE_CELLD],
			serverDir,
			port: await allocateLoopbackPort(),
			logger,
			stopTimeoutMs: 150,
			env: { ...process.env, FAKE_CELLD_MODE: "stubborn" },
		});
		processes.push(stubborn);
		await stubborn.start();
		await stubborn.stop();
		expect(stubborn.running).toBe(false);
	});
});
