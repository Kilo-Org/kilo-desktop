import { lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
	devVarsText,
	localWranglerConfig,
	pagesPublicOrigin,
	prepareServerFolder,
} from "./server-folder.js";

const dirs: string[] = [];

afterEach(async () => {
	await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function tempDir(prefix: string) {
	const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
	dirs.push(dir);
	return dir;
}

const sampleVars = {
	port: 9894,
	kiloAppUrl: "http://127.0.0.1:4321",
	audience: "pages-desktop",
	exchangeSecret: "secret-value",
	sessionSecret: "session-secret",
	outputFrameUrl: "http://127.0.0.1:5432/frame/v2/",
};

describe("devVarsText", () => {
	it("writes the local Pages worker environment including the output frame and Kilo bridge", () => {
		const text = devVarsText(sampleVars);

		expect(text).toContain(`NOTEBOOK_CLOUD_PUBLIC_ORIGIN=${pagesPublicOrigin(9894)}\n`);
		expect(text).toContain("NOTEBOOK_CLOUD_LOCAL_OIDC=true\n");
		expect(text).toContain("PAGES_SIGNED_OUT_HOME=sign-in\n");
		expect(text).toContain("PAGES_OUTPUT_FRAME_URL=http://127.0.0.1:5432/frame/v2/\n");
		expect(text).toContain("PAGES_KILO_APP_URL=http://127.0.0.1:4321\n");
		expect(text).toContain("PAGES_KILO_AUDIENCE=pages-desktop\n");
		expect(text).toContain("PAGES_KILO_EXCHANGE_SECRET=secret-value\n");
	});

	it("omits PAGES_OUTPUT_FRAME_URL when no local output frame is configured", () => {
		const { outputFrameUrl: _, ...withoutFrame } = sampleVars;
		expect(devVarsText(withoutFrame)).not.toContain("PAGES_OUTPUT_FRAME_URL");
	});
});

describe("localWranglerConfig", () => {
	it("adapts a deployment-neutral pages-package wrangler.json for local celld", () => {
		const normalized = localWranglerConfig({
			main: "worker/index.js",
			compatibility_flags: ["global_fetch_strictly_public"],
			preview_urls: false,
			observability: { enabled: true },
			triggers: { crons: ["0 * * * *"] },
			vars: {
				NOTEBOOK_CLOUD_OIDC_FLOW: "server",
				PAGES_OAUTH_METADATA_EGRESS: "public-https",
			},
		});

		expect(normalized["name"]).toBe("nteract-pages-next");
		expect(normalized["main"]).toBe("worker/index.js");
		expect(normalized["triggers"]).toBeUndefined();
		expect(normalized["preview_urls"]).toBeUndefined();
		expect(normalized["observability"]).toBeUndefined();
		expect(normalized["compatibility_flags"]).toBeUndefined();
		expect(normalized["vars"]).toEqual({ NOTEBOOK_CLOUD_OIDC_FLOW: "server" });
		expect(normalized["d1_databases"]).toEqual([
			{ binding: "DB", database_name: "pages-next-auth", database_id: "pages-next-auth" },
			{ binding: "PAGES_USAGE", database_name: "pages-usage", database_id: "pages-usage" },
		]);
		expect(normalized["r2_buckets"]).toEqual([
			{ binding: "PAGES_ASSETS", bucket_name: "pages-images" },
		]);
	});
});

describe("prepareServerFolder", () => {
	it("copies the build, dereferences symlinks, strips cron triggers, and preserves .celld data", async () => {
		const buildDir = await tempDir("pages-build-");
		const serverDir = await tempDir("pages-server-");
		const externalTarget = path.join(await tempDir("pages-link-"), "linked.txt");
		await writeFile(externalTarget, "hello");
		await writeFile(path.join(buildDir, "index.js"), "export default {}");
		await mkdir(path.join(buildDir, "public"));
		await symlink(externalTarget, path.join(buildDir, "public", "linked.txt"));
		await writeFile(
			path.join(buildDir, "wrangler.json"),
			JSON.stringify({ main: "index.js", triggers: { crons: ["0 * * * *"] } }),
		);
		await writeFile(path.join(buildDir, "build-receipt.json"), JSON.stringify({ build_id: "v1" }));

		await mkdir(path.join(serverDir, ".celld", "dev"), { recursive: true });
		await writeFile(path.join(serverDir, ".celld", "dev", "pages.db"), "user-data");
		await writeFile(path.join(serverDir, "stale.txt"), "old");

		const first = await prepareServerFolder({ buildDir, serverDir, vars: sampleVars });
		expect(first.copied).toBe(true);
		expect(await readFile(path.join(serverDir, ".celld", "dev", "pages.db"), "utf8")).toBe(
			"user-data",
		);
		expect((await lstat(path.join(serverDir, "public", "linked.txt"))).isSymbolicLink()).toBe(
			false,
		);
		expect(await readFile(path.join(serverDir, "public", "linked.txt"), "utf8")).toBe("hello");
		const wrangler = JSON.parse(await readFile(path.join(serverDir, "wrangler.json"), "utf8")) as {
			triggers?: unknown;
		};
		expect(wrangler.triggers).toBeUndefined();
		await expect(readFile(path.join(serverDir, "stale.txt"), "utf8")).rejects.toThrow();

		const second = await prepareServerFolder({
			buildDir,
			serverDir,
			vars: { ...sampleVars, exchangeSecret: "rotated" },
		});
		expect(second.copied).toBe(false);
		expect(await readFile(path.join(serverDir, ".dev.vars"), "utf8")).toContain(
			"PAGES_KILO_EXCHANGE_SECRET=rotated",
		);
	});

	it("fails clearly when the build folder has no build-receipt.json", async () => {
		const buildDir = await tempDir("pages-empty-build-");
		const serverDir = await tempDir("pages-server-");

		await expect(prepareServerFolder({ buildDir, serverDir, vars: sampleVars })).rejects.toThrow(
			/build-receipt\.json/,
		);
	});
});
