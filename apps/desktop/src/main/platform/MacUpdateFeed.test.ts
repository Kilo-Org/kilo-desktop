import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { MacUpdateFeed } from "./MacUpdateFeed.js";

let root: string;
let directory: string;

beforeEach(async () => {
	root = await mkdtemp(path.join(tmpdir(), "mac-feed-"));
	directory = path.join(root, "squirrel-mac-feed");
});

afterEach(async () => {
	await rm(root, { recursive: true, force: true });
});

const update = (version: string) => ({
	version,
	name: version,
	notes: "",
	pub_date: "2026-12-18T18:00:00.000Z",
	url: `https://stable.example.com/kilo-desktop/latest/darwin/arm64/Kilo-darwin-arm64-${version}.zip`,
});

describe("MacUpdateFeed", () => {
	it("serves the latest written update at its file URL, replacing the previous one", async () => {
		const feed = new MacUpdateFeed(directory);

		await feed.write(update("1.0.3"));
		await feed.write({ ...update("1.0.4"), sha256: "abc123" });

		const served = JSON.parse(await readFile(fileURLToPath(feed.url), "utf8"));
		expect(served).toEqual({ ...update("1.0.4"), sha256: "abc123" });
		expect(await readdir(directory)).toEqual(["update.json"]);
	});
});
