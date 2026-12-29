import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { readUserBashPermissions } from "./user-bash-permission.js";

const dirs: string[] = [];
afterEach(async () => {
	await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function configDir(files: Record<string, unknown>): Promise<string> {
	const dir = await mkdtemp(path.join(tmpdir(), "kilo-bash-perm-"));
	dirs.push(dir);
	await Promise.all(
		Object.entries(files).map(([name, content]) =>
			writeFile(path.join(dir, name), JSON.stringify(content)),
		),
	);
	return dir;
}

describe("readUserBashPermissions", () => {
	it("returns nothing when a directory sets no bash permission", async () => {
		const dir = await configDir({ "kilo.jsonc": { permission: { edit: "allow" } } });
		await expect(readUserBashPermissions([dir])).resolves.toEqual([]);
	});

	it("merges every config file in the directory, not just the first", async () => {
		const dir = await configDir({
			"kilo.jsonc": {},
			"config.json": { permission: { bash: { "cp *": "deny" } } },
		});
		await expect(readUserBashPermissions([dir])).resolves.toEqual([{ "cp *": "deny" }]);
	});

	it("lets a later-loaded file override an earlier one, in Kilo's load order", async () => {
		// opencode.jsonc loads after kilo.jsonc, so its allow wins.
		const dir = await configDir({
			"kilo.jsonc": { permission: { bash: { "cp *": "deny" } } },
			"opencode.jsonc": { permission: { bash: { "cp *": "allow" } } },
		});
		await expect(readUserBashPermissions([dir])).resolves.toEqual([{ "cp *": "allow" }]);
	});

	it("drops a pattern a later file deletes with null", async () => {
		const dir = await configDir({
			"config.json": { permission: { bash: { "cp *": "deny", "mv *": "deny" } } },
			"kilo.json": { permission: { bash: { "cp *": null } } },
		});
		await expect(readUserBashPermissions([dir])).resolves.toEqual([{ "mv *": "deny" }]);
	});

	it("promotes a scalar bash to a `*` rule and merges it", async () => {
		const dir = await configDir({
			"config.json": { permission: { bash: "deny" } },
			"kilo.jsonc": { permission: { bash: { "ls *": "allow" } } },
		});
		await expect(readUserBashPermissions([dir])).resolves.toEqual([
			{ "*": "deny", "ls *": "allow" },
		]);
	});

	it("reads a deny under a wildcard permission key such as bash*", async () => {
		const dir = await configDir({
			"kilo.jsonc": { permission: { "bash*": { "cp *": "deny" } } },
		});
		await expect(readUserBashPermissions([dir])).resolves.toEqual([{ "cp *": "deny" }]);
	});

	it("merges `bash` and `bash*` keys, with the later key winning", async () => {
		const dir = await configDir({
			"kilo.jsonc": { permission: { bash: { "cp *": "allow" }, "bash*": { "cp *": "deny" } } },
		});
		await expect(readUserBashPermissions([dir])).resolves.toEqual([{ "cp *": "deny" }]);
	});

	it("reads each directory in turn", async () => {
		const first = await configDir({ "kilo.jsonc": { permission: { bash: { "cp *": "deny" } } } });
		const second = await configDir({ "kilo.jsonc": { permission: { bash: "allow" } } });
		await expect(readUserBashPermissions([first, second])).resolves.toEqual([
			{ "cp *": "deny" },
			{ "*": "allow" },
		]);
	});
});
