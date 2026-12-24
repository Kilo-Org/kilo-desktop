import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createMemoryStorage } from "@kilo-desktop/kernel/testing";

import { PERMISSION_LOG_LIMIT, WorkspaceConfig } from "../../contracts";
import { bootWorkSessions, chat, FakeCore } from "../test-boot";

const run = promisify(execFile);
let root: string;

beforeEach(async () => {
	root = await realpath(await mkdtemp(path.join(tmpdir(), "kilo-workspace-config-")));
});

afterEach(async () => {
	await rm(root, { recursive: true, force: true });
});

async function workspaceIn(name: string, files: Record<string, string> = {}) {
	const dir = path.join(root, name);
	await mkdir(dir, { recursive: true });
	for (const [file, contents] of Object.entries(files)) {
		await mkdir(path.dirname(path.join(dir, file)), { recursive: true });
		await writeFile(path.join(dir, file), contents);
	}
	const { get, workspaces } = await bootWorkSessions({
		storage: createMemoryStorage("/data/kilo.work-sessions"),
		core: false,
	});
	const created = await workspaces.methods.create({ folders: [{ path: dir, isPrimary: true }] });
	const summary = () => get.get(WorkspaceConfig)!.methods.summary({ workspaceId: created.id });
	return { dir, summary };
}

describe("a workspace's config", () => {
	it("is empty when the primary folder has no kilo.json", async () => {
		const { summary } = await workspaceIn("app");

		await expect(summary()).resolves.toEqual({ file: null, overrides: [] });
	});

	it("lists the settings its kilo.json sets, by the page that owns them", async () => {
		const { dir, summary } = await workspaceIn("app", {
			"kilo.jsonc": `{
				// comments are allowed
				"model": "anthropic/claude-opus-4-6",
				"default_agent": "plan",
				"permission": { "bash": "ask", "edit": "allow" },
				"instructions": ["CONTEXT.md"],
				"mcp": { "paper": { "type": "remote", "url": "https://x.test", "enabled": false }, "docs": { "type": "local", "command": ["docs"] } },
			}`,
		});

		await expect(summary()).resolves.toEqual({
			file: { path: path.join(dir, "kilo.jsonc"), displayPath: "app/kilo.jsonc", tracked: false },
			overrides: [
				{ setting: "Default model", page: "models", value: "anthropic/claude-opus-4-6" },
				{ setting: "Default agent", page: "agents", value: "plan" },
				{ setting: "Permission rules", page: "permissions", value: "2 rules" },
				{ setting: "Instruction files", page: "memory", value: "1 file" },
				{ setting: "paper MCP", page: "tools", value: "Off in this workspace" },
				{ setting: "docs MCP", page: "tools", value: "Added in this workspace" },
			],
		});
	});

	it("finds the config under .kilo and knows when git tracks it", async () => {
		const { dir, summary } = await workspaceIn("app", {
			".kilo/kilo.json": JSON.stringify({ small_model: "openai/gpt-5-mini" }),
		});
		await run("git", ["init", "-q"], { cwd: dir });
		await run("git", ["add", ".kilo/kilo.json"], { cwd: dir });

		await expect(summary()).resolves.toEqual({
			file: {
				path: path.join(dir, ".kilo", "kilo.json"),
				displayPath: "app/.kilo/kilo.json",
				tracked: true,
			},
			overrides: [{ setting: "Small model", page: "models", value: "openai/gpt-5-mini" }],
		});
	});

	it("explains a config file it can't parse", async () => {
		const { summary } = await workspaceIn("app", { "kilo.json": "{ not json" });

		const result = await summary();

		expect(result.overrides).toEqual([]);
		expect(result.error).toMatch(/couldn't be read/);
	});
});

describe("instruction files", () => {
	async function setUp(
		files: Record<string, string> = {},
		globalFiles: Record<string, string> = {},
	) {
		const globalDir = path.join(root, "global-config");
		await mkdir(globalDir, { recursive: true });
		for (const [file, contents] of Object.entries(globalFiles)) {
			await writeFile(path.join(globalDir, file), contents);
		}
		const dir = path.join(root, "app");
		await mkdir(dir, { recursive: true });
		for (const [file, contents] of Object.entries(files)) {
			await mkdir(path.dirname(path.join(dir, file)), { recursive: true });
			await writeFile(path.join(dir, file), contents);
		}
		const { get, workspaces } = await bootWorkSessions({
			storage: createMemoryStorage("/data/kilo.work-sessions"),
			core: false,
			options: {
				workspaces: () => ({ folderCheckIntervalMs: 60_000, globalConfigDir: globalDir }),
			},
		});
		const created = await workspaces.methods.create({ folders: [{ path: dir, isPrimary: true }] });
		const config = get.get(WorkspaceConfig)!.methods;
		return { dir, globalDir, config, workspaceId: created.id };
	}

	it("lists workspace files before global ones", async () => {
		const { dir, globalDir, config, workspaceId } = await setUp(
			{
				"AGENTS.md": "# agents",
				"CONTEXT.md": "# context",
				"kilo.json": JSON.stringify({ instructions: ["docs/style.md", "rules/*.md"] }),
			},
			{ "AGENTS.md": "# me", "kilo.json": JSON.stringify({ instructions: ["security.md"] }) },
		);

		await expect(config.instructionFiles({ workspaceId })).resolves.toEqual({
			files: [
				{
					entry: "AGENTS.md",
					path: path.join(dir, "AGENTS.md"),
					scope: "workspace",
					source: "discovered",
					exists: true,
				},
				{
					entry: "CONTEXT.md",
					path: path.join(dir, "CONTEXT.md"),
					scope: "workspace",
					source: "discovered",
					exists: true,
				},
				{
					entry: "docs/style.md",
					path: path.join(dir, "docs/style.md"),
					scope: "workspace",
					source: "config",
					exists: false,
				},
				{ entry: "rules/*.md", path: null, scope: "workspace", source: "config", exists: null },
				{
					entry: path.join(globalDir, "AGENTS.md"),
					path: path.join(globalDir, "AGENTS.md"),
					scope: "global",
					source: "discovered",
					exists: true,
				},
				{
					entry: path.join(globalDir, "security.md"),
					path: path.join(globalDir, "security.md"),
					scope: "global",
					source: "config",
					exists: false,
				},
			],
		});
	});

	it("adds files to the workspace's kilo.json, keeping its comments, and removes them", async () => {
		const { dir, config, workspaceId } = await setUp({
			"kilo.jsonc": '{\n\t// my model\n\t"model": "a/b"\n}\n',
			"docs/style.md": "style",
		});

		const added = await config.addInstructionFiles({
			workspaceId,
			paths: [path.join(dir, "docs/style.md"), "/elsewhere/rules.md"],
		});

		expect(added.files.map((file) => [file.entry, file.source])).toEqual([
			["docs/style.md", "config"],
			["/elsewhere/rules.md", "config"],
		]);
		const written = await readFile(path.join(dir, "kilo.jsonc"), "utf8");
		expect(written).toContain("// my model");
		expect(written).toContain('"docs/style.md"');

		const removed = await config.removeInstructionFile({ workspaceId, entry: "docs/style.md" });
		expect(removed.files.map((file) => file.entry)).toEqual(["/elsewhere/rules.md"]);
	});

	it("removes instructions by their displayed paths in both scopes", async () => {
		const { config, workspaceId } = await setUp(
			{ "kilo.json": JSON.stringify({ instructions: ["./notes.md", "rules/*.md"] }) },
			{ "kilo.json": JSON.stringify({ instructions: ["security.md"] }) },
		);
		const { files } = await config.instructionFiles({ workspaceId });
		for (const file of files) {
			if (file.path) {
				await config.removeInstructionFile({
					workspaceId: file.scope === "global" ? null : workspaceId,
					entry: file.entry,
				});
			}
		}
		const remaining = await config.instructionFiles({ workspaceId });
		expect(remaining.files.map((file) => file.entry)).toEqual(["rules/*.md"]);
	});

	it("creates kilo.json when the workspace has none", async () => {
		const { dir, config, workspaceId } = await setUp({ "notes.md": "n" });

		await config.addInstructionFiles({ workspaceId, paths: [path.join(dir, "notes.md")] });

		expect(JSON.parse(await readFile(path.join(dir, "kilo.json"), "utf8"))).toEqual({
			instructions: ["notes.md"],
		});
	});
});

describe("workspace models", () => {
	async function setUp(
		files: Record<string, string> = {},
		globalFiles: Record<string, string> = {},
	) {
		const globalDir = path.join(root, "global-config");
		await mkdir(globalDir, { recursive: true });
		for (const [file, contents] of Object.entries(globalFiles)) {
			await writeFile(path.join(globalDir, file), contents);
		}
		const dir = path.join(root, "app");
		await mkdir(dir, { recursive: true });
		for (const [file, contents] of Object.entries(files)) {
			await writeFile(path.join(dir, file), contents);
		}
		const { get, workspaces } = await bootWorkSessions({
			storage: createMemoryStorage("/data/kilo.work-sessions"),
			core: false,
			options: {
				workspaces: () => ({ folderCheckIntervalMs: 60_000, globalConfigDir: globalDir }),
			},
		});
		const created = await workspaces.methods.create({ folders: [{ path: dir, isPrimary: true }] });
		return { dir, config: get.get(WorkspaceConfig)!.methods, workspaceId: created.id };
	}

	it("reports the workspace's models next to the global ones", async () => {
		const { config, workspaceId } = await setUp(
			{
				"kilo.json": JSON.stringify({
					model: "anthropic/opus",
					agent: { plan: { variant: "high" } },
				}),
			},
			{
				"kilo.json": JSON.stringify({
					model: "anthropic/sonnet",
					small_model: "anthropic/haiku",
					default_agent: "plan",
				}),
			},
		);

		await expect(config.models({ workspaceId })).resolves.toEqual({
			workspace: { model: "anthropic/opus", smallModel: null, effort: "high" },
			global: { model: "anthropic/sonnet", smallModel: "anthropic/haiku", effort: null },
			defaultAgent: "plan",
		});
	});

	it("sets and clears workspace models in kilo.json, leaving the rest", async () => {
		const { dir, config, workspaceId } = await setUp({
			"kilo.jsonc": '{\n\t// keep me\n\t"instructions": ["a.md"]\n}\n',
		});

		const set = await config.setModels({
			workspaceId,
			model: "openai/gpt-5",
			smallModel: "openai/gpt-5-mini",
			effort: "low",
		});
		expect(set.workspace).toEqual({
			model: "openai/gpt-5",
			smallModel: "openai/gpt-5-mini",
			effort: "low",
		});
		expect(set.defaultAgent).toBe("code");
		const written = await readFile(path.join(dir, "kilo.jsonc"), "utf8");
		expect(written).toContain("// keep me");
		expect(written).toContain('"variant": "low"');

		const cleared = await config.setModels({ workspaceId, model: null, effort: null });
		expect(cleared.workspace).toEqual({
			model: null,
			smallModel: "openai/gpt-5-mini",
			effort: null,
		});
		expect(await readFile(path.join(dir, "kilo.jsonc"), "utf8")).toContain('"a.md"');
	});
});

describe("permissions", () => {
	async function setUp(
		files: Record<string, string> = {},
		globalFiles: Record<string, string> = {},
	) {
		const globalDir = path.join(root, "global-config");
		await mkdir(globalDir, { recursive: true });
		for (const [file, contents] of Object.entries(globalFiles)) {
			await writeFile(path.join(globalDir, file), contents);
		}
		const dir = path.join(root, "app");
		await mkdir(dir, { recursive: true });
		for (const [file, contents] of Object.entries(files)) {
			await writeFile(path.join(dir, file), contents);
		}
		const core = new FakeCore();
		let id = 0;
		const { get, workspaces } = await bootWorkSessions({
			storage: createMemoryStorage("/data/kilo.work-sessions"),
			core,
			options: {
				workspaces: () => ({
					folderCheckIntervalMs: 60_000,
					globalConfigDir: globalDir,
					createId: () => `id-${++id}`,
					now: () => 1_000 + id,
				}),
			},
		});
		const created = await workspaces.methods.create({ folders: [{ path: dir, isPrimary: true }] });
		core.upsert(chat("ses_1", { workspaceId: created.id }));
		return {
			dir,
			core,
			workspaces,
			config: get.get(WorkspaceConfig)!,
			workspaceId: created.id,
		};
	}

	it("lists workspace rules before global ones, as written in kilo.json", async () => {
		const { config, workspaceId } = await setUp(
			{
				"kilo.json": JSON.stringify({
					permission: { bash: { "pnpm test*": "allow" }, edit: "ask" },
				}),
			},
			{
				"kilo.json": JSON.stringify({
					permission: { bash: { "git status*": "allow", "rm *": null } },
				}),
			},
		);

		await expect(config.methods.permissionRules({ workspaceId })).resolves.toEqual({
			workspace: [
				{ tool: "bash", pattern: "pnpm test*", action: "allow" },
				{ tool: "edit", pattern: "*", action: "ask" },
			],
			global: [{ tool: "bash", pattern: "git status*", action: "allow" }],
		});
	});

	it("adds and removes workspace rules, keeping a tool's existing rule", async () => {
		const { dir, config, workspaceId } = await setUp({
			"kilo.jsonc": '{\n\t// mine\n\t"permission": { "bash": "ask" }\n}\n',
		});

		const added = await config.methods.addPermissionRule({
			workspaceId,
			rule: { tool: "bash", pattern: "pnpm test*", action: "allow" },
		});
		expect(added.workspace).toEqual([
			{ tool: "bash", pattern: "*", action: "ask" },
			{ tool: "bash", pattern: "pnpm test*", action: "allow" },
		]);
		expect(await readFile(path.join(dir, "kilo.jsonc"), "utf8")).toContain("// mine");

		const removed = await config.methods.removePermissionRule({
			workspaceId,
			tool: "bash",
			pattern: "*",
		});
		expect(removed.workspace).toEqual([{ tool: "bash", pattern: "pnpm test*", action: "allow" }]);
		const last = await config.methods.removePermissionRule({
			workspaceId,
			tool: "bash",
			pattern: "pnpm test*",
		});
		expect(last.workspace).toEqual([]);
	});

	it("logs each decision made in the workspace's chats, newest first", async () => {
		const { core, config, workspaceId } = await setUp();
		const logged: unknown[] = [];
		config.on("permission-logged", (event) => logged.push(event.workspaceId));

		core.replied({
			chatId: "ses_1",
			permissionId: "per_1",
			permission: "bash",
			patterns: ["pnpm test"],
			reply: "once",
			interactive: false,
		});
		core.replied({
			chatId: "ses_1",
			permissionId: "per_2",
			permission: "edit",
			patterns: [".github/workflows/ci.yml"],
			reply: "reject",
			interactive: true,
		});
		core.replied({
			chatId: "ses_unknown",
			permissionId: "per_3",
			patterns: [],
			reply: "once",
			interactive: true,
		});

		await vi.waitFor(() => expect(logged).toEqual([workspaceId, workspaceId]));
		const { entries } = await config.methods.permissionLog({ workspaceId });
		expect(
			entries.map(({ tool, patterns, decision, by }) => ({ tool, patterns, decision, by })),
		).toEqual([
			{ tool: "edit", patterns: [".github/workflows/ci.yml"], decision: "blocked", by: "you" },
			{ tool: "bash", patterns: ["pnpm test"], decision: "allowed-once", by: "auto" },
		]);

		await config.methods.clearPermissionLog({ workspaceId });
		await expect(config.methods.permissionLog({ workspaceId })).resolves.toEqual({ entries: [] });
	});

	it("keeps only the most recent decisions", async () => {
		const { core, config, workspaceId } = await setUp();

		for (let index = 0; index < PERMISSION_LOG_LIMIT + 5; index += 1) {
			core.replied({
				chatId: "ses_1",
				permissionId: `per_${index}`,
				permission: "bash",
				patterns: [`echo ${index}`],
				reply: "always",
				interactive: true,
			});
		}

		await vi.waitFor(async () => {
			const { entries } = await config.methods.permissionLog({ workspaceId });
			expect(entries).toHaveLength(PERMISSION_LOG_LIMIT);
			expect(entries[0]!.patterns).toEqual([`echo ${PERMISSION_LOG_LIMIT + 4}`]);
		});
	});
});

describe("workspace MCP switches", () => {
	async function setUp(files: Record<string, string>) {
		const dir = path.join(root, "app");
		await mkdir(dir, { recursive: true });
		for (const [file, contents] of Object.entries(files)) {
			await writeFile(path.join(dir, file), contents);
		}
		const { get, workspaces } = await bootWorkSessions({
			storage: createMemoryStorage("/data/kilo.work-sessions"),
			core: false,
		});
		const created = await workspaces.methods.create({ folders: [{ path: dir, isPrimary: true }] });
		return { dir, config: get.get(WorkspaceConfig)!.methods, workspaceId: created.id };
	}

	it("lists the servers the workspace configures or switches", async () => {
		const { config, workspaceId } = await setUp({
			"kilo.json": JSON.stringify({
				mcp: {
					paper: { enabled: false },
					playwright: { type: "local", command: ["npx", "@playwright/mcp"] },
				},
			}),
		});

		await expect(config.mcpServers({ workspaceId })).resolves.toEqual({
			servers: [
				{ name: "paper", enabled: false, defined: false },
				{ name: "playwright", enabled: true, defined: true },
			],
		});
	});

	it("switches an inherited server off here, and back to following the App", async () => {
		const { dir, config, workspaceId } = await setUp({ "kilo.json": "{}\n" });

		await config.setMcpEnabled({ workspaceId, name: "paper", enabled: false });
		expect(JSON.parse(await readFile(path.join(dir, "kilo.json"), "utf8"))).toEqual({
			mcp: { paper: { enabled: false } },
		});

		const back = await config.setMcpEnabled({ workspaceId, name: "paper", enabled: true });
		expect(back.servers).toEqual([]);
		expect(JSON.parse(await readFile(path.join(dir, "kilo.json"), "utf8"))).toEqual({});
	});

	it("keeps a workspace's own server when switching it", async () => {
		const { dir, config, workspaceId } = await setUp({
			"kilo.json": JSON.stringify({ mcp: { local: { type: "local", command: ["x"] } } }),
		});

		await config.setMcpEnabled({ workspaceId, name: "local", enabled: false });
		await config.setMcpEnabled({ workspaceId, name: "local", enabled: true });

		expect(JSON.parse(await readFile(path.join(dir, "kilo.json"), "utf8"))).toEqual({
			mcp: { local: { type: "local", command: ["x"], enabled: true } },
		});
	});
});

describe("workspace agent switches", () => {
	async function setUp(contents: string) {
		const dir = path.join(root, "app");
		await mkdir(dir, { recursive: true });
		await writeFile(path.join(dir, "kilo.json"), contents);
		const { get, workspaces } = await bootWorkSessions({
			storage: createMemoryStorage("/data/kilo.work-sessions"),
			core: false,
		});
		const created = await workspaces.methods.create({ folders: [{ path: dir, isPrimary: true }] });
		const read = async () => JSON.parse(await readFile(path.join(dir, "kilo.json"), "utf8"));
		return { config: get.get(WorkspaceConfig)!.methods, workspaceId: created.id, read };
	}

	it("turns an agent off in the workspace and back to following the app", async () => {
		const { config, workspaceId, read } = await setUp(JSON.stringify({ model: "a/b" }));

		await config.setAgentEnabled({ workspaceId, name: "planner", enabled: false });
		expect(await read()).toEqual({ model: "a/b", agent: { planner: { disable: true } } });

		await config.setAgentEnabled({ workspaceId, name: "planner", enabled: true });
		expect(await read()).toEqual({ model: "a/b" });
	});

	it("reports the workspaces that turn an agent off", async () => {
		const { config, workspaceId } = await setUp("{}");

		await expect(config.agentDisabledIn({ name: "planner" })).resolves.toEqual({
			workspaceIds: [],
		});
		await config.setAgentEnabled({ workspaceId, name: "planner", enabled: false });

		await expect(config.agentDisabledIn({ name: "planner" })).resolves.toEqual({
			workspaceIds: [workspaceId],
		});
	});

	it("keeps the rest of an agent the workspace configures", async () => {
		const { config, workspaceId, read } = await setUp(
			JSON.stringify({ agent: { planner: { model: "a/b" }, other: { prompt: "x" } } }),
		);

		await config.setAgentEnabled({ workspaceId, name: "planner", enabled: false });
		await config.setAgentEnabled({ workspaceId, name: "planner", enabled: true });

		expect(await read()).toEqual({ agent: { planner: { model: "a/b" }, other: { prompt: "x" } } });
	});
});

describe("Global Defaults", () => {
	async function setUp(
		workspaceFiles: Record<string, string>,
		globalFiles: Record<string, string> = {},
	) {
		const globalDir = path.join(root, "global-config");
		await mkdir(globalDir, { recursive: true });
		for (const [file, contents] of Object.entries(globalFiles)) {
			await writeFile(path.join(globalDir, file), contents);
		}
		const dir = path.join(root, "app");
		await mkdir(dir, { recursive: true });
		for (const [file, contents] of Object.entries(workspaceFiles)) {
			await writeFile(path.join(dir, file), contents);
		}
		const reloaded: string[] = [];
		const { get, workspaces } = await bootWorkSessions({
			storage: createMemoryStorage("/data/kilo.work-sessions"),
			core: false,
			options: {
				workspaces: () => ({
					folderCheckIntervalMs: 60_000,
					globalConfigDir: globalDir,
					reloadDirectory: async (directory: string) => void reloaded.push(directory),
				}),
			},
		});
		const created = await workspaces.methods.create({ folders: [{ path: dir, isPrimary: true }] });
		const read = async () => JSON.parse(await readFile(path.join(globalDir, "kilo.json"), "utf8"));
		return {
			dir,
			globalDir,
			config: get.get(WorkspaceConfig)!.methods,
			workspaceId: created.id,
			read,
			reloaded,
		};
	}

	it("does not edit a fallback config when the preferred file cannot be read", async () => {
		const { config, globalDir, read } = await setUp({}, { "kilo.json": "{}" });
		await mkdir(path.join(globalDir, "kilo.jsonc"));

		await expect(config.setDefaultAgent({ workspaceId: null, agent: "plan" })).rejects.toThrow(
			/kilo.jsonc/,
		);
		expect(await read()).toEqual({});
	});

	it("keeps concurrent edits to different global settings", async () => {
		const { config, read } = await setUp({}, { "kilo.json": "{}" });

		await Promise.all([
			config.setDefaultAgent({ workspaceId: null, agent: "plan" }),
			config.setMemorySettings({ workspaceId: null, memoryModel: "a/fast" }),
		]);

		expect(await read()).toEqual({ default_agent: "plan", memory_model: "a/fast" });
	});

	it("reads and writes the global config, reloading every workspace", async () => {
		const { dir, config, read, reloaded } = await setUp(
			{},
			{ "kilo.json": JSON.stringify({ model: "a/sonnet" }) },
		);

		await expect(config.models({ workspaceId: null })).resolves.toMatchObject({
			workspace: { model: "a/sonnet", smallModel: null },
			global: { model: null },
		});
		await config.setModels({ workspaceId: null, smallModel: "a/haiku" });
		await config.addPermissionRule({
			workspaceId: null,
			rule: { tool: "bash", pattern: "git *", action: "allow" },
		});

		expect(await read()).toEqual({
			model: "a/sonnet",
			small_model: "a/haiku",
			permission: { bash: { "git *": "allow" } },
		});
		await expect(config.permissionRules({ workspaceId: null })).resolves.toEqual({
			workspace: [{ tool: "bash", pattern: "git *", action: "allow" }],
			global: [],
		});
		expect(reloaded).toEqual([dir, dir]);
	});

	it("lists only global instruction files for Global Defaults", async () => {
		const { globalDir, config } = await setUp({ "AGENTS.md": "ws" }, { "AGENTS.md": "me" });

		const { files } = await config.instructionFiles({ workspaceId: null });

		expect(files.map((file) => [file.entry, file.scope])).toEqual([
			[path.join(globalDir, "AGENTS.md"), "global"],
		]);
	});

	it("reports the workspaces that override each default", async () => {
		const { config, workspaceId } = await setUp({
			"kilo.json": JSON.stringify({
				model: "a/opus",
				instructions: ["x.md"],
				permission: { edit: "ask" },
			}),
		});

		const { overrides } = await config.globalOverrides({});

		expect(overrides).toEqual({
			model: [{ workspaceId, value: "a/opus" }],
			smallModel: [],
			effort: [],
			instructions: [{ workspaceId, value: "1 file" }],
			permissions: [{ workspaceId, value: "1 rule" }],
			mcp: [],
			memoryModel: [],
			commitPrompt: [],
			defaultAgent: [],
		});
	});

	it("sets the memory model and commit prompt for a workspace, next to the global ones", async () => {
		const { dir, config, workspaceId } = await setUp(
			{ "kilo.json": JSON.stringify({ commit_message: { prompt: "Old" } }) },
			{ "kilo.json": JSON.stringify({ memory_model: "a/haiku" }) },
		);

		await expect(config.memorySettings({ workspaceId })).resolves.toEqual({
			own: { memoryModel: null, commitPrompt: "Old" },
			inherited: { memoryModel: "a/haiku", commitPrompt: null },
		});
		await config.setMemorySettings({ workspaceId, memoryModel: "a/opus", commitPrompt: null });

		expect(JSON.parse(await readFile(path.join(dir, "kilo.json"), "utf8"))).toEqual({
			memory_model: "a/opus",
		});
		const { overrides } = await config.globalOverrides({});
		expect(overrides.memoryModel).toEqual([{ workspaceId, value: "a/opus" }]);
	});

	it("sets the global memory model and commit prompt for Global Defaults", async () => {
		const { config, read } = await setUp({});

		await config.setMemorySettings({
			workspaceId: null,
			commitPrompt: "Use Conventional Commits.",
		});

		expect(await read()).toEqual({ commit_message: { prompt: "Use Conventional Commits." } });
		await expect(config.memorySettings({ workspaceId: null })).resolves.toEqual({
			own: { memoryModel: null, commitPrompt: "Use Conventional Commits." },
			inherited: { memoryModel: null, commitPrompt: null },
		});
	});

	it("sets a workspace's default agent next to the global one, and lists its switched-off agents", async () => {
		const { config, workspaceId } = await setUp(
			{
				"kilo.json": JSON.stringify({ agent: { ask: { disable: true }, plan: { model: "a/b" } } }),
			},
			{ "kilo.json": JSON.stringify({ default_agent: "code" }) },
		);

		await expect(config.defaultAgent({ workspaceId })).resolves.toEqual({
			own: null,
			inherited: "code",
		});
		await config.setDefaultAgent({ workspaceId, agent: "plan" });
		await expect(config.defaultAgent({ workspaceId })).resolves.toEqual({
			own: "plan",
			inherited: "code",
		});
		await expect(config.disabledAgents({ workspaceId })).resolves.toEqual({ names: ["ask"] });
		expect((await config.globalOverrides({})).overrides.defaultAgent).toEqual([
			{ workspaceId, value: "plan" },
		]);
	});

	it("reloads the workspace's folder after a workspace change", async () => {
		const { dir, config, workspaceId, reloaded } = await setUp({ "kilo.json": "{}" });

		await config.setModels({ workspaceId, model: "a/opus" });

		expect(reloaded).toEqual([dir]);
	});
});
