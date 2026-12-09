import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import type { MainHostServices } from "@kilo-desktop/kernel";

import { defaultCelld, defaultServerBuild, localUser } from "./assets.js";

const dirs: string[] = [];

afterEach(async () => {
	await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function tempDir() {
	const dir = await mkdtemp(path.join(os.tmpdir(), "pages-assets-"));
	dirs.push(dir);
	return dir;
}

function hostWithRoot(root: string): Pick<MainHostServices, "assets"> {
	return {
		assets: { resolve: (subpath) => path.join(root, subpath) },
	};
}

describe("locating celld", () => {
	it("prefers PAGES_CELLD_PATH when it exists", async () => {
		const root = await tempDir();
		const envCelld = path.join(root, "custom-celld");
		await writeFile(envCelld, "");

		expect(defaultCelld(hostWithRoot(root), { PAGES_CELLD_PATH: envCelld }, "darwin")).toBe(
			envCelld,
		);
	});

	it("prefers target-scoped resources/celld/<platform>-<arch>/celld and falls back to flat resources/celld/", async () => {
		const root = await tempDir();
		await mkdir(path.join(root, "resources/celld/darwin-arm64"), { recursive: true });
		const targetScoped = path.join(root, "resources/celld/darwin-arm64/celld");
		const flat = path.join(root, "resources/celld/celld");
		const win = path.join(root, "resources/celld/celld.exe");
		await writeFile(targetScoped, "");
		await writeFile(flat, "");
		await writeFile(win, "");

		expect(defaultCelld(hostWithRoot(root), {}, "darwin", "arm64")).toBe(targetScoped);
		expect(defaultCelld(hostWithRoot(root), {}, "linux", "x64")).toBe(flat);
		expect(defaultCelld(hostWithRoot(root), {}, "win32", "x64")).toBe(win);
	});

	it("returns undefined when neither exists or assets.resolve throws", async () => {
		const root = await tempDir();
		const throwingHost: Pick<MainHostServices, "assets"> = {
			assets: {
				resolve() {
					throw new Error("outside root");
				},
			},
		};

		expect(
			defaultCelld(throwingHost, { PAGES_CELLD_PATH: path.join(root, "missing") }, "darwin"),
		).toBeUndefined();
	});
});

describe("locating the Pages build", () => {
	it("requires build-receipt.json in the build folder", async () => {
		const root = await tempDir();
		const staged = path.join(root, "resources/pages-server");
		await mkdir(staged, { recursive: true });

		expect(defaultServerBuild(hostWithRoot(root), {})).toBeUndefined();

		await writeFile(path.join(staged, "build-receipt.json"), "{}");
		expect(defaultServerBuild(hostWithRoot(root), {})).toBe(staged);
	});

	it("prefers PAGES_SERVER_DIR when it holds a receipt", async () => {
		const root = await tempDir();
		const dev = path.join(root, "dist");
		await mkdir(dev, { recursive: true });
		await writeFile(path.join(dev, "build-receipt.json"), "{}");

		expect(defaultServerBuild(hostWithRoot(root), { PAGES_SERVER_DIR: dev })).toBe(dev);
	});
});

describe("localUser", () => {
	it("uses the OS username and falls back when unavailable", () => {
		expect(localUser(() => "ada")).toEqual({ id: "local-user", name: "ada" });
		expect(localUser(() => "")).toEqual({ id: "local-user", name: "Local User" });
		expect(
			localUser(() => {
				throw new Error("no passwd entry");
			}),
		).toEqual({ id: "local-user", name: "Local User" });
	});
});
