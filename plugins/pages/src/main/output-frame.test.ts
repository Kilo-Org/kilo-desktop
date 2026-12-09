import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { localFrameCsp, startLocalOutputFrame, type OutputFrameServer } from "./output-frame.js";

const SAMPLE_CSP = [
	"sandbox allow-scripts",
	"default-src 'none'",
	"script-src 'unsafe-inline' 'wasm-unsafe-eval' https: blob:",
	"style-src 'unsafe-inline' https:",
	"font-src https: data:",
].join("; ");

const servers: OutputFrameServer[] = [];
const dirs: string[] = [];

afterEach(async () => {
	await Promise.all(servers.splice(0).map((server) => server.close()));
	await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function tempDir() {
	const dir = await mkdtemp(path.join(os.tmpdir(), "pages-output-frame-"));
	dirs.push(dir);
	return dir;
}

describe("localFrameCsp", () => {
	it("adds a local loopback origin to script-src, style-src, and font-src", () => {
		const rewritten = localFrameCsp("http://localhost:9894", SAMPLE_CSP);

		expect(rewritten).toContain(
			"script-src 'unsafe-inline' 'wasm-unsafe-eval' https: blob: http://localhost:9894",
		);
		expect(rewritten).toContain("style-src 'unsafe-inline' https: http://localhost:9894");
		expect(rewritten).toContain("font-src https: data: http://localhost:9894");
	});

	it("returns the policy unchanged for https origins and rejects non-loopback http or paths", () => {
		expect(localFrameCsp("https://pages.example.com", SAMPLE_CSP)).toBe(SAMPLE_CSP);
		expect(() => localFrameCsp("http://example.com", SAMPLE_CSP)).toThrow(/loopback/);
		expect(() => localFrameCsp("http://localhost:9894/pages", SAMPLE_CSP)).toThrow(/Not an origin/);
		expect(() => localFrameCsp("http://localhost:9894", "default-src 'none'")).toThrow(
			/has no script-src/,
		);
	});
});

describe("startLocalOutputFrame", () => {
	it("serves the bundled output worker on 127.0.0.1 with the rewritten local CSP", async () => {
		const dir = await tempDir();
		const workerPath = path.join(dir, "worker.js");
		await writeFile(
			workerPath,
			`export default {
				fetch(request) {
					const path = new URL(request.url).pathname;
					if (path === "/health") return new Response("pages-output-v2 test", { status: 200 });
					if (path === "/frame/v2/") {
						return new Response("<!doctype html><html></html>", {
							status: 200,
							headers: {
								"content-type": "text/html; charset=utf-8",
								"content-security-policy": ${JSON.stringify(SAMPLE_CSP)},
							},
						});
					}
					return new Response("Not available", { status: 404 });
				},
			};`,
		);

		const server = await startLocalOutputFrame({
			workerPath,
			pagesOrigin: "http://localhost:9894",
		});
		servers.push(server);

		expect(server.url).toBe(`${server.origin}/frame/v2/`);
		expect(server.origin).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);

		const frame = await fetch(server.url);
		expect(frame.status).toBe(200);
		expect(await frame.text()).toContain("<!doctype html>");
		expect(frame.headers.get("content-security-policy")).toContain("http://localhost:9894");

		const health = await fetch(`${server.origin}/health`);
		expect(health.status).toBe(200);
		expect(await health.text()).toBe("pages-output-v2 test");
	});

	it("rejects a worker module that does not export default.fetch", async () => {
		const dir = await tempDir();
		const workerPath = path.join(dir, "bad-worker.js");
		await writeFile(workerPath, "export default {};");

		await expect(
			startLocalOutputFrame({ workerPath, pagesOrigin: "http://localhost:9894" }),
		).rejects.toThrow(/default\.fetch/);
	});
});
