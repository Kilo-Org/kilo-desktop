import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import type * as atomically from "atomically";
import { parse } from "jsonc-parser";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
	KILO_CONFIG_FILENAME,
	OWNERSHIP_SIDECAR_FILENAME,
	KiloConfigManager,
} from "./KiloConfigManager.js";

/**
 * Fails an atomic write to a file with this name, as a crash or full disk
 * would: the next one, or the one after `skip` successful writes to it.
 */
const faults = vi.hoisted(() => ({
	failWriteTo: undefined as { name: string; skip: number } | undefined,
}));
vi.mock("atomically", async (importOriginal) => {
	const actual = await importOriginal<typeof atomically>();
	const writeFile = async (
		filePath: string,
		data: string,
		options?: Exclude<Parameters<typeof atomically.writeFile>[2], (...args: never[]) => unknown>,
	) => {
		const fault = faults.failWriteTo;
		if (fault && String(filePath).endsWith(fault.name)) {
			if (fault.skip > 0) fault.skip -= 1;
			else {
				faults.failWriteTo = undefined;
				throw new Error("interrupted write");
			}
		}
		return actual.writeFile(filePath, data, options);
	};
	return { ...actual, writeFile };
});

const SOURCE_ONE = "feature-one";
const SOURCE_TWO = "feature-two";
const NEWER_FORMAT = {
	kind: "skipped-error",
	reason: "a newer Kilo Desktop wrote the ownership file",
} as const;
const LEGACY_OWNERSHIP_SIDECAR_FILENAME = ".anaconda-desktop-ownership.json";

describe("KiloConfigManager", () => {
	let tempDirectory: string;
	let configDirectory: string;

	beforeEach(async () => {
		tempDirectory = await mkdtemp(path.join(tmpdir(), "kilo-mcp-config-"));
		configDirectory = path.join(tempDirectory, "config", "kilo");
		await mkdir(configDirectory, { recursive: true });
	});

	afterEach(async () => {
		faults.failWriteTo = undefined;
		await rm(tempDirectory, { recursive: true, force: true });
	});

	async function readConfig(): Promise<Record<string, Record<string, unknown> | undefined>> {
		return parse(
			await readFile(path.join(configDirectory, KILO_CONFIG_FILENAME), "utf8"),
		) as Record<string, Record<string, unknown> | undefined>;
	}

	it("serializes concurrent writers so both Desktop-owned entries survive", async () => {
		const config = new KiloConfigManager(configDirectory);

		await Promise.all([
			config.setMcpEntry(SOURCE_ONE, "one", {
				type: "remote",
				url: "https://one.test/mcp",
			}),
			config.setMcpEntry(SOURCE_TWO, "two", {
				type: "remote",
				url: "https://two.test/mcp",
			}),
		]);

		expect((await readConfig()).mcp).toEqual({
			one: { type: "remote", url: "https://one.test/mcp" },
			two: { type: "remote", url: "https://two.test/mcp" },
		});
		const sidecar = JSON.parse(
			await readFile(path.join(configDirectory, OWNERSHIP_SIDECAR_FILENAME), "utf8"),
		) as { ownedEntryKeys: string[]; owners: Record<string, string> };
		expect(sidecar.ownedEntryKeys).toEqual(["mcp:one", "mcp:two"]);
		expect(sidecar.owners).toEqual({ "mcp:one": SOURCE_ONE, "mcp:two": SOURCE_TWO });
	});

	it("lists Desktop-owned MCP entries with their contributing source", async () => {
		const config = new KiloConfigManager(configDirectory);
		await config.setMcpEntry(SOURCE_ONE, "one", {
			type: "remote",
			url: "https://one.test/mcp",
		});
		await config.setProviderEntry(SOURCE_TWO, "provider", {
			name: "Provider",
		});

		await expect(config.listMcpEntries()).resolves.toEqual([{ id: "one", sourceId: SOURCE_ONE }]);
	});

	it("lists only MCP entries owned by the requested source", async () => {
		const config = new KiloConfigManager(configDirectory);
		await config.setMcpEntry(SOURCE_ONE, "one", { type: "remote" });
		await config.setMcpEntry(SOURCE_ONE, "two", { type: "remote" });
		await config.setMcpEntry(SOURCE_TWO, "other", { type: "remote" });
		await config.setProviderEntry(SOURCE_ONE, "provider", { name: "Provider" });

		await expect(config.listOwnedEntryIds("mcp", SOURCE_ONE)).resolves.toEqual(["one", "two"]);
		await expect(config.listOwnedEntryIds("mcp", SOURCE_TWO)).resolves.toEqual(["other"]);
	});

	it("owns agent and command entries per section and source, beside the user's", async () => {
		await writeFile(
			path.join(configDirectory, KILO_CONFIG_FILENAME),
			`${JSON.stringify({ agent: { mine: { prompt: "user agent" } } })}\n`,
		);
		const config = new KiloConfigManager(configDirectory);
		const reviewer = { description: "Reviews", prompt: "Review it.", mode: "subagent" };

		await expect(config.setEntry("agent", SOURCE_ONE, "reviewer", reviewer)).resolves.toEqual({
			kind: "written",
			reason: "updated",
		});
		await config.setEntry("command", SOURCE_ONE, "reviewer", { template: "Review $ARGUMENTS" });
		await config.setEntry("command", SOURCE_TWO, "other", { template: "Other" });
		await expect(
			config.setEntry("agent", SOURCE_ONE, "mine", { prompt: "taken over" }),
		).resolves.toEqual({ kind: "skipped", reason: "entry-not-owned" });

		expect(await readConfig()).toEqual({
			agent: { mine: { prompt: "user agent" }, reviewer },
			command: {
				reviewer: { template: "Review $ARGUMENTS" },
				other: { template: "Other" },
			},
		});
		await expect(config.listOwnedEntryIds("agent", SOURCE_ONE)).resolves.toEqual(["reviewer"]);
		await expect(config.listOwnedEntryIds("command", SOURCE_ONE)).resolves.toEqual(["reviewer"]);
		await expect(config.listOwnedEntryIds("mcp", SOURCE_ONE)).resolves.toEqual([]);

		await expect(config.removeEntry("agent", SOURCE_ONE, "reviewer")).resolves.toEqual({
			kind: "removed",
			reason: "explicit",
		});
		await expect(config.removeEntry("command", SOURCE_ONE, "other")).resolves.toEqual({
			kind: "skipped",
			reason: "owned-by-other-source",
		});
		expect((await readConfig()).agent).toEqual({ mine: { prompt: "user agent" } });
	});

	it("preserves user comments and refuses to claim an entry Desktop does not own", async () => {
		const filePath = path.join(configDirectory, KILO_CONFIG_FILENAME);
		await writeFile(
			filePath,
			`{
  // user-owned entry
  "mcp": { "shared": { "type": "remote", "url": "https://user.test" } }
}
`,
		);
		const config = new KiloConfigManager(configDirectory);

		await expect(
			config.setMcpEntry(SOURCE_ONE, "shared", {
				type: "remote",
				url: "https://desktop.test",
			}),
		).resolves.toEqual({ kind: "skipped", reason: "entry-not-owned" });
		expect(await readFile(filePath, "utf8")).toContain("// user-owned entry");
		expect((await readConfig()).mcp?.shared).toEqual({
			type: "remote",
			url: "https://user.test",
		});
	});

	it("adds a Desktop-owned permission rule beside user rules", async () => {
		const filePath = path.join(configDirectory, KILO_CONFIG_FILENAME);
		await writeFile(filePath, `{\n  "permission": { "bash": "allow" }\n}\n`);
		const config = new KiloConfigManager(configDirectory);

		await expect(config.setPermissionEntry(SOURCE_ONE, "suggest", "deny")).resolves.toEqual({
			kind: "written",
			reason: "updated",
		});
		await expect(config.setPermissionEntry(SOURCE_ONE, "suggest", "deny")).resolves.toEqual({
			kind: "skipped",
			reason: "up-to-date",
		});
		expect(parse(await readFile(filePath, "utf8"))).toEqual({
			permission: { bash: "allow", suggest: "deny" },
		});
	});

	it("leaves a user-authored permission rule for the same tool alone", async () => {
		const filePath = path.join(configDirectory, KILO_CONFIG_FILENAME);
		await writeFile(filePath, `{\n  "permission": { "suggest": "allow" }\n}\n`);
		const config = new KiloConfigManager(configDirectory);

		await expect(config.setPermissionEntry(SOURCE_ONE, "suggest", "deny")).resolves.toEqual({
			kind: "skipped",
			reason: "entry-not-owned",
		});
		expect(parse(await readFile(filePath, "utf8"))).toEqual({
			permission: { suggest: "allow" },
		});
	});

	it("removes only sidecar-owned entries", async () => {
		const config = new KiloConfigManager(configDirectory);
		await config.setMcpEntry(SOURCE_ONE, "owned", {
			type: "remote",
			url: "https://owned.test",
		});

		await expect(config.removeMcpEntry(SOURCE_ONE, "owned")).resolves.toEqual({
			kind: "removed",
			reason: "explicit",
		});
		expect((await readConfig()).mcp).not.toHaveProperty("owned");
		await expect(
			readFile(path.join(configDirectory, OWNERSHIP_SIDECAR_FILENAME), "utf8"),
		).rejects.toThrow(/ENOENT/);
	});

	it("prevents one source from overwriting or removing another source's entry", async () => {
		const config = new KiloConfigManager(configDirectory);
		await config.setMcpEntry(SOURCE_ONE, "shared", {
			type: "remote",
			url: "https://one.test/mcp",
		});

		await expect(
			config.setMcpEntry(SOURCE_TWO, "shared", {
				type: "remote",
				url: "https://two.test/mcp",
			}),
		).resolves.toEqual({ kind: "skipped", reason: "owned-by-other-source" });
		await expect(config.removeMcpEntry(SOURCE_TWO, "shared")).resolves.toEqual({
			kind: "skipped",
			reason: "owned-by-other-source",
		});
		expect((await readConfig()).mcp?.shared).toEqual({
			type: "remote",
			url: "https://one.test/mcp",
		});

		await expect(
			config.setMcpEntry(SOURCE_ONE, "shared", {
				type: "remote",
				url: "https://one.test/updated",
			}),
		).resolves.toMatchObject({ kind: "written" });
		expect((await readConfig()).mcp?.shared).toMatchObject({
			url: "https://one.test/updated",
		});
	});

	it("snapshots entries before queued writes", async () => {
		const config = new KiloConfigManager(configDirectory);
		const entry: Record<string, unknown> = { type: "remote", url: "https://original.test" };
		const writing = config.setMcpEntry(SOURCE_ONE, "snapshot", entry);
		entry.url = "https://mutated.test";

		await writing;
		expect((await readConfig()).mcp?.snapshot).toMatchObject({
			url: "https://original.test",
		});
	});

	it("creates, updates, and removes a Desktop-owned provider", async () => {
		const config = new KiloConfigManager(configDirectory);

		await expect(
			config.setProviderEntry(SOURCE_ONE, "kilo-desktop-model-server", {
				name: "Local",
				npm: "@ai-sdk/openai-compatible",
				options: { baseURL: "http://127.0.0.1:43123/v1" },
			}),
		).resolves.toEqual({ kind: "written", reason: "created" });
		await expect(
			config.setProviderEntry(SOURCE_ONE, "kilo-desktop-model-server", {
				name: "Local inference",
				npm: "@ai-sdk/openai-compatible",
				options: { baseURL: "http://127.0.0.1:43124/v1" },
			}),
		).resolves.toEqual({ kind: "written", reason: "updated" });
		expect((await readConfig()).provider?.["kilo-desktop-model-server"]).toEqual({
			name: "Local inference",
			npm: "@ai-sdk/openai-compatible",
			options: { baseURL: "http://127.0.0.1:43124/v1" },
		});

		await expect(
			config.removeProviderEntry(SOURCE_ONE, "kilo-desktop-model-server"),
		).resolves.toEqual({
			kind: "removed",
			reason: "explicit",
		});
		expect((await readConfig()).provider).not.toHaveProperty("kilo-desktop-model-server");
	});

	it("migrates legacy ownership and renames the Desktop-owned local provider", async () => {
		await writeFile(
			path.join(configDirectory, KILO_CONFIG_FILENAME),
			`${JSON.stringify({ provider: { "anaconda-local": { name: "Local" } } })}\n`,
		);
		await writeFile(
			path.join(configDirectory, LEGACY_OWNERSHIP_SIDECAR_FILENAME),
			`${JSON.stringify({
				version: 4,
				ownedEntryKeys: ["provider:anaconda-local"],
				owners: { "provider:anaconda-local": "local-inference" },
			})}\n`,
		);
		const config = new KiloConfigManager(configDirectory);

		await expect(
			config.replaceProviderEntry("local-inference", "kilo-desktop-model-server", {
				name: "Local model server",
			}),
		).resolves.toEqual({ kind: "written", reason: "updated" });

		expect((await readConfig()).provider).toEqual({
			"kilo-desktop-model-server": { name: "Local model server" },
		});
		const sidecar = JSON.parse(
			await readFile(path.join(configDirectory, OWNERSHIP_SIDECAR_FILENAME), "utf8"),
		) as { ownedEntryKeys: string[]; owners: Record<string, string> };
		expect(sidecar.ownedEntryKeys).toEqual(["provider:kilo-desktop-model-server"]);
		expect(sidecar.owners).toEqual({
			"provider:kilo-desktop-model-server": "local-inference",
		});
		await expect(
			readFile(path.join(configDirectory, LEGACY_OWNERSHIP_SIDECAR_FILENAME), "utf8"),
		).rejects.toThrow(/ENOENT/);
	});

	it("folds a legacy sidecar left beside the current one so its entries stay removable", async () => {
		await writeFile(
			path.join(configDirectory, KILO_CONFIG_FILENAME),
			`${JSON.stringify({
				mcp: {
					desktop: { type: "local" },
					notebooks: { type: "local" },
					"nteract-mcp": { type: "local" },
				},
			})}\n`,
		);
		await writeFile(
			path.join(configDirectory, OWNERSHIP_SIDECAR_FILENAME),
			`${JSON.stringify({
				version: 4,
				ownedEntryKeys: ["mcp:desktop"],
				owners: { "mcp:desktop": "kilo-server" },
			})}\n`,
		);
		await writeFile(
			path.join(configDirectory, LEGACY_OWNERSHIP_SIDECAR_FILENAME),
			`${JSON.stringify({
				version: 4,
				ownedEntryKeys: ["mcp:desktop", "mcp:notebooks", "mcp:nteract-mcp"],
				owners: {
					"mcp:desktop": "stale-owner",
					"mcp:notebooks": "notebook",
					"mcp:nteract-mcp": "notebook",
				},
			})}\n`,
		);
		const config = new KiloConfigManager(configDirectory);

		await expect(config.listOwnedEntryIds("mcp", "notebook")).resolves.toEqual([
			"notebooks",
			"nteract-mcp",
		]);
		await expect(config.listOwnedEntryIds("mcp", "kilo-server")).resolves.toEqual(["desktop"]);
		await expect(config.removeMcpEntry("notebook", "notebooks")).resolves.toEqual({
			kind: "removed",
			reason: "explicit",
		});

		expect(Object.keys((await readConfig()).mcp ?? {})).toEqual(["desktop", "nteract-mcp"]);
		await expect(
			readFile(path.join(configDirectory, LEGACY_OWNERSHIP_SIDECAR_FILENAME), "utf8"),
		).rejects.toThrow(/ENOENT/);
	});

	it("removes the reserved legacy local provider without ownership metadata", async () => {
		await writeFile(
			path.join(configDirectory, KILO_CONFIG_FILENAME),
			`${JSON.stringify({ provider: { "anaconda-local": { name: "User local" } } })}\n`,
		);
		const config = new KiloConfigManager(configDirectory);

		await expect(
			config.replaceProviderEntry("local-inference", "kilo-desktop-model-server", {
				name: "Local model server",
			}),
		).resolves.toEqual({ kind: "written", reason: "updated" });
		expect((await readConfig()).provider).toEqual({
			"kilo-desktop-model-server": { name: "Local model server" },
		});
	});

	it("refuses to overwrite an unowned renamed provider", async () => {
		await writeFile(
			path.join(configDirectory, KILO_CONFIG_FILENAME),
			`${JSON.stringify({
				provider: { "kilo-desktop-model-server": { name: "User server" } },
			})}\n`,
		);
		const config = new KiloConfigManager(configDirectory);

		await expect(
			config.replaceProviderEntry("local-inference", "kilo-desktop-model-server", {
				name: "Local model server",
			}),
		).resolves.toEqual({ kind: "skipped", reason: "entry-not-owned" });
		expect((await readConfig()).provider).toEqual({
			"kilo-desktop-model-server": { name: "User server" },
		});
	});

	it("preserves JSONC while refusing to overwrite a user-owned provider", async () => {
		const filePath = path.join(configDirectory, KILO_CONFIG_FILENAME);
		await writeFile(
			filePath,
			`{
  // keep this provider and comment
  "provider": {
    "user-local": { "name": "User local", "npm": "@ai-sdk/openai-compatible" },
  },
  // keep unrelated settings
  "theme": "system",
}
`,
		);
		const config = new KiloConfigManager(configDirectory);

		await expect(
			config.setProviderEntry(SOURCE_ONE, "user-local", {
				name: "Desktop local",
			}),
		).resolves.toEqual({ kind: "skipped", reason: "entry-not-owned" });
		await expect(
			config.setProviderEntry(SOURCE_ONE, "kilo-desktop-model-server", {
				name: "Local",
			}),
		).resolves.toMatchObject({ kind: "written" });

		const text = await readFile(filePath, "utf8");
		expect(text).toContain("// keep this provider and comment");
		expect(text).toContain("// keep unrelated settings");
		expect((await readConfig()).provider).toEqual({
			"user-local": { name: "User local", npm: "@ai-sdk/openai-compatible" },
			"kilo-desktop-model-server": { name: "Local" },
		});
	});

	it("owns the same entry id independently in mcp and provider sections", async () => {
		const config = new KiloConfigManager(configDirectory);

		await config.setMcpEntry(SOURCE_ONE, "shared", {
			type: "remote",
			url: "https://example.test/mcp",
		});
		await expect(
			config.setProviderEntry(SOURCE_TWO, "shared", {
				name: "Shared provider",
			}),
		).resolves.toMatchObject({ kind: "written" });

		const contents = await readConfig();
		expect(contents.mcp?.shared).toMatchObject({ type: "remote" });
		expect(contents.provider?.shared).toEqual({ name: "Shared provider" });
		const sidecar = JSON.parse(
			await readFile(path.join(configDirectory, OWNERSHIP_SIDECAR_FILENAME), "utf8"),
		) as { ownedEntryKeys: string[]; owners: Record<string, string> };
		expect(sidecar.ownedEntryKeys).toEqual(["mcp:shared", "provider:shared"]);
		expect(sidecar.owners).toEqual({
			"mcp:shared": SOURCE_ONE,
			"provider:shared": SOURCE_TWO,
		});
	});

	it("prevents one source from changing another source's provider", async () => {
		const config = new KiloConfigManager(configDirectory);
		await config.setProviderEntry(SOURCE_ONE, "kilo-desktop-model-server", { name: "Local" });

		await expect(
			config.setProviderEntry(SOURCE_TWO, "kilo-desktop-model-server", { name: "Other" }),
		).resolves.toEqual({ kind: "skipped", reason: "owned-by-other-source" });
		await expect(
			config.removeProviderEntry(SOURCE_TWO, "kilo-desktop-model-server"),
		).resolves.toEqual({
			kind: "skipped",
			reason: "owned-by-other-source",
		});
		expect((await readConfig()).provider?.["kilo-desktop-model-server"]).toEqual({ name: "Local" });
	});

	it("skips an idempotent provider write without changing the config", async () => {
		const config = new KiloConfigManager(configDirectory);
		const entry = {
			name: "Local",
			options: { baseURL: "http://127.0.0.1:43123/v1" },
		};
		await config.setProviderEntry(SOURCE_ONE, "kilo-desktop-model-server", entry);
		const before = await readFile(path.join(configDirectory, KILO_CONFIG_FILENAME), "utf8");

		await expect(
			config.setProviderEntry(SOURCE_ONE, "kilo-desktop-model-server", entry),
		).resolves.toEqual({
			kind: "skipped",
			reason: "up-to-date",
		});
		expect(await readFile(path.join(configDirectory, KILO_CONFIG_FILENAME), "utf8")).toBe(before);
	});

	it("migrates the current flat MCP ownership sidecar to section-qualified keys", async () => {
		await writeFile(
			path.join(configDirectory, KILO_CONFIG_FILENAME),
			`${JSON.stringify({
				mcp: { shared: { type: "remote", url: "https://one.test/mcp" } },
			})}\n`,
		);
		await writeFile(
			path.join(configDirectory, OWNERSHIP_SIDECAR_FILENAME),
			`${JSON.stringify({
				version: 3,
				ownedEntryIds: ["shared"],
				owners: { shared: SOURCE_ONE },
			})}\n`,
		);
		const config = new KiloConfigManager(configDirectory);

		await expect(
			config.setProviderEntry(SOURCE_TWO, "shared", { name: "Shared provider" }),
		).resolves.toMatchObject({ kind: "written" });

		const sidecar = JSON.parse(
			await readFile(path.join(configDirectory, OWNERSHIP_SIDECAR_FILENAME), "utf8"),
		) as { version: number; ownedEntryKeys: string[]; owners: Record<string, string> };
		expect(sidecar).toEqual({
			version: 5,
			ownedEntryKeys: ["mcp:shared", "provider:shared"],
			owners: {
				"mcp:shared": SOURCE_ONE,
				"provider:shared": SOURCE_TWO,
			},
		});
	});

	it("leaves an ownership file a newer build wrote untouched, and changes nothing it owns", async () => {
		const configFile = path.join(configDirectory, KILO_CONFIG_FILENAME);
		const sidecarFile = path.join(configDirectory, OWNERSHIP_SIDECAR_FILENAME);
		const config = `${JSON.stringify({ mcp: { shared: { type: "remote", url: "https://one.test/mcp" } } })}\n`;
		const newer = `${JSON.stringify({
			version: 6,
			ownedEntryKeys: ["mcp:shared", "skill:review"],
			owners: { "mcp:shared": SOURCE_ONE, "skill:review": SOURCE_TWO },
			addedLater: { "mcp:shared": "kept" },
		})}\n`;
		await writeFile(configFile, config);
		await writeFile(sidecarFile, newer);
		await writeFile(
			path.join(configDirectory, ".anaconda-desktop-ownership.json"),
			`${JSON.stringify({ ownedEntryIds: ["old"] })}\n`,
		);
		const manager = new KiloConfigManager(configDirectory);

		await expect(manager.listOwnedEntryIds("mcp", SOURCE_ONE)).resolves.toEqual(["shared"]);
		await expect(
			manager.setMcpEntry(SOURCE_ONE, "shared", { type: "remote", url: "https://two.test/mcp" }),
		).resolves.toEqual(NEWER_FORMAT);
		await expect(manager.setProviderEntry(SOURCE_TWO, "local", { name: "Local" })).resolves.toEqual(
			NEWER_FORMAT,
		);
		await expect(manager.setDefault(SOURCE_TWO, "compaction", "auto", false)).resolves.toEqual(
			NEWER_FORMAT,
		);

		expect(await readFile(sidecarFile, "utf8")).toBe(newer);
		expect(await readFile(configFile, "utf8")).toBe(config);
	});

	it("treats a newer ownership file it can't read as off limits instead of owning nothing", async () => {
		const configFile = path.join(configDirectory, KILO_CONFIG_FILENAME);
		const sidecarFile = path.join(configDirectory, OWNERSHIP_SIDECAR_FILENAME);
		const config = `${JSON.stringify({ mcp: { shared: { type: "remote", url: "https://one.test/mcp" } } })}\n`;
		const newer = `${JSON.stringify({
			version: 6,
			entries: [{ section: "mcp", name: "shared", owner: SOURCE_ONE }],
		})}\n`;
		await writeFile(configFile, config);
		await writeFile(sidecarFile, newer);
		const manager = new KiloConfigManager(configDirectory);

		await expect(
			manager.setMcpEntry(SOURCE_TWO, "added", { type: "remote", url: "https://two.test/mcp" }),
		).resolves.toEqual(NEWER_FORMAT);
		await expect(manager.removeMcpEntry(SOURCE_ONE, "shared")).resolves.toEqual(NEWER_FORMAT);

		expect(await readFile(sidecarFile, "utf8")).toBe(newer);
		expect(await readFile(configFile, "utf8")).toBe(config);
	});

	describe("Desktop defaults for scalar keys", () => {
		const DEFAULTS = "kilo.core/defaults";
		const sidecarFile = () => path.join(configDirectory, OWNERSHIP_SIDECAR_FILENAME);
		const readSidecarJson = async () =>
			JSON.parse(await readFile(sidecarFile(), "utf8")) as {
				version: number;
				ownedEntryKeys: string[];
				owners: Record<string, string>;
				defaults?: Record<string, unknown>;
			};

		it("writes the default when the key is absent and records the written value", async () => {
			await writeFile(
				path.join(configDirectory, KILO_CONFIG_FILENAME),
				`{\n  // mine\n  "compaction": { "auto": true }\n}\n`,
			);
			const config = new KiloConfigManager(configDirectory);

			await expect(
				config.setDefault(DEFAULTS, "compaction", "threshold_percent", 80),
			).resolves.toEqual({ kind: "written", reason: "updated" });

			expect((await readConfig()).compaction).toEqual({ auto: true, threshold_percent: 80 });
			expect(await readFile(path.join(configDirectory, KILO_CONFIG_FILENAME), "utf8")).toContain(
				"// mine",
			);
			expect(await readSidecarJson()).toEqual({
				version: 5,
				ownedEntryKeys: ["compaction:threshold_percent"],
				owners: { "compaction:threshold_percent": DEFAULTS },
				defaults: { "compaction:threshold_percent": 80 },
			});
		});

		it("keeps a value the person wrote and never takes it over", async () => {
			await writeFile(
				path.join(configDirectory, KILO_CONFIG_FILENAME),
				`${JSON.stringify({ compaction: { threshold_percent: 60 } })}\n`,
			);
			const config = new KiloConfigManager(configDirectory);

			await expect(
				config.setDefault(DEFAULTS, "compaction", "threshold_percent", 80),
			).resolves.toEqual({ kind: "skipped", reason: "entry-not-owned" });

			expect((await readConfig()).compaction).toEqual({ threshold_percent: 60 });
			await expect(readFile(sidecarFile(), "utf8")).rejects.toThrow(/ENOENT/);
		});

		it("is up to date on a second run, and updates a value Desktop still owns", async () => {
			const config = new KiloConfigManager(configDirectory);
			await config.setDefault(DEFAULTS, "compaction", "threshold_percent", 80);

			await expect(
				config.setDefault(DEFAULTS, "compaction", "threshold_percent", 80),
			).resolves.toEqual({ kind: "skipped", reason: "up-to-date" });
			await expect(
				config.setDefault(DEFAULTS, "compaction", "threshold_percent", 75),
			).resolves.toEqual({ kind: "written", reason: "updated" });

			expect((await readConfig()).compaction).toEqual({ threshold_percent: 75 });
			expect((await readSidecarJson()).defaults).toEqual({ "compaction:threshold_percent": 75 });
		});

		it("hands the key to the person once they change Desktop's value", async () => {
			const config = new KiloConfigManager(configDirectory);
			await config.setDefault(DEFAULTS, "compaction", "threshold_percent", 80);
			await config.setMcpEntry(SOURCE_ONE, "one", { type: "remote" });
			await writeFile(
				path.join(configDirectory, KILO_CONFIG_FILENAME),
				`${JSON.stringify({
					mcp: { one: { type: "remote" } },
					compaction: { threshold_percent: 70 },
				})}\n`,
			);

			await expect(
				config.setDefault(DEFAULTS, "compaction", "threshold_percent", 80),
			).resolves.toEqual({ kind: "skipped", reason: "entry-not-owned" });
			await expect(
				config.setDefault(DEFAULTS, "compaction", "threshold_percent", 85),
			).resolves.toEqual({ kind: "skipped", reason: "entry-not-owned" });

			expect((await readConfig()).compaction).toEqual({ threshold_percent: 70 });
			expect(await readSidecarJson()).toEqual({
				version: 5,
				ownedEntryKeys: ["mcp:one"],
				owners: { "mcp:one": SOURCE_ONE },
			});
		});

		it("adopts its own value from a sidecar an older build rewrote without the recorded value", async () => {
			await writeFile(
				path.join(configDirectory, KILO_CONFIG_FILENAME),
				`${JSON.stringify({ compaction: { threshold_percent: 80 } })}\n`,
			);
			await writeFile(
				sidecarFile(),
				`${JSON.stringify({
					version: 4,
					ownedEntryKeys: ["compaction:threshold_percent"],
					owners: { "compaction:threshold_percent": DEFAULTS },
				})}\n`,
			);
			const config = new KiloConfigManager(configDirectory);

			await expect(
				config.setDefault(DEFAULTS, "compaction", "threshold_percent", 80),
			).resolves.toEqual({ kind: "skipped", reason: "up-to-date" });
			expect((await readSidecarJson()).defaults).toEqual({ "compaction:threshold_percent": 80 });
		});

		it("keeps the value a legacy sidecar recorded when folding it into the current one", async () => {
			await writeFile(
				path.join(configDirectory, KILO_CONFIG_FILENAME),
				`${JSON.stringify({ compaction: { threshold_percent: 80 } })}\n`,
			);
			await writeFile(
				sidecarFile(),
				`${JSON.stringify({
					version: 5,
					ownedEntryKeys: ["mcp:desktop"],
					owners: { "mcp:desktop": "kilo-server" },
				})}\n`,
			);
			await writeFile(
				path.join(configDirectory, LEGACY_OWNERSHIP_SIDECAR_FILENAME),
				`${JSON.stringify({
					version: 5,
					ownedEntryKeys: ["compaction:threshold_percent"],
					owners: { "compaction:threshold_percent": DEFAULTS },
					defaults: { "compaction:threshold_percent": 80 },
				})}\n`,
			);
			const config = new KiloConfigManager(configDirectory);

			await expect(
				config.setDefault(DEFAULTS, "compaction", "threshold_percent", 75),
			).resolves.toEqual({ kind: "written", reason: "updated" });
			expect((await readConfig()).compaction).toEqual({ threshold_percent: 75 });
		});

		it("retries a default whose config write was interrupted", async () => {
			const config = new KiloConfigManager(configDirectory);
			faults.failWriteTo = { name: KILO_CONFIG_FILENAME, skip: 0 };
			await expect(
				config.setDefault(DEFAULTS, "compaction", "threshold_percent", 80),
			).rejects.toThrow("interrupted write");

			await expect(
				config.setDefault(DEFAULTS, "compaction", "threshold_percent", 80),
			).resolves.toEqual({ kind: "written", reason: "created" });
			expect((await readConfig()).compaction).toEqual({ threshold_percent: 80 });
		});

		it("retries an update whose config write was interrupted", async () => {
			const config = new KiloConfigManager(configDirectory);
			await config.setDefault(DEFAULTS, "compaction", "threshold_percent", 80);
			faults.failWriteTo = { name: KILO_CONFIG_FILENAME, skip: 0 };
			await expect(
				config.setDefault(DEFAULTS, "compaction", "threshold_percent", 75),
			).rejects.toThrow("interrupted write");

			await expect(
				config.setDefault(DEFAULTS, "compaction", "threshold_percent", 75),
			).resolves.toEqual({ kind: "written", reason: "updated" });
			expect((await readConfig()).compaction).toEqual({ threshold_percent: 75 });
			expect((await readSidecarJson()).defaults).toEqual({ "compaction:threshold_percent": 75 });
		});

		it("adopts its own update when recording it in the sidecar was interrupted", async () => {
			const config = new KiloConfigManager(configDirectory);
			await config.setDefault(DEFAULTS, "compaction", "threshold_percent", 80);
			faults.failWriteTo = { name: OWNERSHIP_SIDECAR_FILENAME, skip: 1 };
			await expect(
				config.setDefault(DEFAULTS, "compaction", "threshold_percent", 75),
			).rejects.toThrow("interrupted write");

			await expect(
				config.setDefault(DEFAULTS, "compaction", "threshold_percent", 75),
			).resolves.toEqual({ kind: "skipped", reason: "up-to-date" });
			expect((await readSidecarJson()).defaults).toEqual({ "compaction:threshold_percent": 75 });
			await expect(
				config.setDefault(DEFAULTS, "compaction", "threshold_percent", 70),
			).resolves.toEqual({ kind: "written", reason: "updated" });
		});

		it("still owns an update whose recording was interrupted when the default changes again", async () => {
			const config = new KiloConfigManager(configDirectory);
			await config.setDefault(DEFAULTS, "compaction", "threshold_percent", 80);
			faults.failWriteTo = { name: OWNERSHIP_SIDECAR_FILENAME, skip: 1 };
			await expect(
				config.setDefault(DEFAULTS, "compaction", "threshold_percent", 75),
			).rejects.toThrow("interrupted write");

			await expect(
				config.setDefault(DEFAULTS, "compaction", "threshold_percent", 70),
			).resolves.toEqual({ kind: "written", reason: "updated" });
			expect((await readConfig()).compaction).toEqual({ threshold_percent: 70 });
			const sidecar = await readSidecarJson();
			expect(sidecar.defaults).toEqual({ "compaction:threshold_percent": 70 });
			expect(sidecar).not.toHaveProperty("pending");
		});

		it("leaves a person's edit that matches a later default theirs", async () => {
			const config = new KiloConfigManager(configDirectory);
			await config.setDefault(DEFAULTS, "compaction", "threshold_percent", 80);
			await writeFile(
				path.join(configDirectory, KILO_CONFIG_FILENAME),
				`${JSON.stringify({ compaction: { threshold_percent: 85 } })}\n`,
			);

			await expect(
				config.setDefault(DEFAULTS, "compaction", "threshold_percent", 85),
			).resolves.toEqual({ kind: "skipped", reason: "entry-not-owned" });
			await expect(
				config.setDefault(DEFAULTS, "compaction", "threshold_percent", 90),
			).resolves.toEqual({ kind: "skipped", reason: "entry-not-owned" });
			expect((await readConfig()).compaction).toEqual({ threshold_percent: 85 });
		});

		it("skips an unparseable config with a warning", async () => {
			const warnings: string[] = [];
			await writeFile(path.join(configDirectory, KILO_CONFIG_FILENAME), "{ not json");
			const config = new KiloConfigManager(configDirectory, {
				info() {},
				warn: (message: string) => warnings.push(message),
				error() {},
			});

			await expect(
				config.setDefault(DEFAULTS, "compaction", "threshold_percent", 80),
			).resolves.toMatchObject({ kind: "skipped-error" });
			expect(warnings.join("\n")).toContain("Refusing to touch");
			expect(await readFile(path.join(configDirectory, KILO_CONFIG_FILENAME), "utf8")).toBe(
				"{ not json",
			);
		});
	});
});
