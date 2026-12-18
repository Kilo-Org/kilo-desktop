import { mkdir, symlink, writeFile } from "node:fs/promises";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";

import { testPlugin } from "@kilo-desktop/kernel/testing";

import { KiloConfigInspection, Tool, defineTool } from "../../contracts";
import { bootAgent, cleanUpAgents, tempDir } from "../../test/agent/boot";
import { FakeKiloChats } from "../../test/agent/fake-kilo-chats";
import { REDACTED } from "./config-redaction";
import {
	MAX_CONFIG_FILE_BYTES,
	readRedactedConfigFile,
	resolveProjectConfigFile,
} from "./config-inspection";

afterEach(async () => {
	await cleanUpAgents();
});

describe("resolveProjectConfigFile", () => {
	it("prefers .kilo/kilo.jsonc over .kilo/kilo.json and opencode.json", async () => {
		const project = await tempDir("kilo-project-");
		await mkdir(path.join(project, ".kilo"), { recursive: true });
		await writeFile(path.join(project, "opencode.json"), "{}");
		expect(await resolveProjectConfigFile(project)).toEqual({
			path: path.join(project, "opencode.json"),
			exists: true,
		});

		await writeFile(path.join(project, ".kilo", "kilo.json"), "{}");
		expect(await resolveProjectConfigFile(project)).toEqual({
			path: path.join(project, ".kilo", "kilo.json"),
			exists: true,
		});

		await writeFile(path.join(project, ".kilo", "kilo.jsonc"), "{}");
		expect(await resolveProjectConfigFile(project)).toEqual({
			path: path.join(project, ".kilo", "kilo.jsonc"),
			exists: true,
		});
	});

	it("returns .kilo/kilo.json with exists=false when no project config exists", async () => {
		const project = await tempDir("kilo-project-empty-");
		expect(await resolveProjectConfigFile(project)).toEqual({
			path: path.join(project, ".kilo", "kilo.json"),
			exists: false,
		});
	});
});

describe("kilo.core/config-inspection", () => {
	it("inspects user global, project, KILO_CONFIG_DIR + ownership, KILO_CONFIG_CONTENT, session permissions, and tools with secrets redacted", async () => {
		const projectDir = await tempDir("kilo-inspect-proj-");
		await mkdir(path.join(projectDir, ".kilo"), { recursive: true });
		const fakeProjectKey = ["sk", "proj", "FAKE".repeat(4)].join("-");
		await writeFile(
			path.join(projectDir, ".kilo", "kilo.jsonc"),
			`{
				// Project override with secret token that must be redacted
				"permission": { "bash": "allow" },
				"provider": {
					"acme": { "options": { "apiKey": "${fakeProjectKey}", "baseURL": "https://acme.example" } }
				}
			}`,
		);

		const chats = new FakeKiloChats();
		chats.configByDirectory[projectDir] = {
			plugin: ["@kilocode/kilo-indexing"],
			mcp: {
				corp: {
					type: "remote",
					url: "https://mcp.corp.local",
					headers: { Authorization: "Bearer live-secret-token" },
				},
			},
		};
		chats.agentsByDirectory[projectDir] = [
			{
				name: "plan",
				displayName: "Plan",
				mode: "primary",
				native: true,
				permission: [
					{ permission: "*", pattern: "*", action: "deny" },
					{ permission: "edit", pattern: ".kilo/plans/*.md", action: "allow" },
				],
			},
		];
		const toolPlugin = testPlugin("kilo.sample", {
			manifest: {
				contributes: {
					extensions: {
						"kilo.core/tool": [
							{ id: "run_action", title: "Run action", approval: "ask", destructive: true },
						],
					},
				},
			},
			entry: {
				register: (sdk) => {
					sdk.extensions.implement(
						Tool,
						"run_action",
						defineTool({
							description: "Runs an action",
							input: z.object({}),
							run: () => "ok",
						}),
					);
				},
			},
		});

		const { kernel, storage } = await bootAgent({
			plugins: [toolPlugin],
			chats,
			waitForServer: true,
		});

		const userConfigDir = path.join(storage, "user-config");
		await mkdir(userConfigDir, { recursive: true });
		await writeFile(
			path.join(userConfigDir, "kilo.jsonc"),
			`{
				"permission": { "edit": "ask" },
				"mcp": {
					"corp": {
						"type": "remote",
						"url": "https://mcp.corp.local",
						"headers": { "Authorization": "Bearer secret-corp-token" }
					}
				}
			}`,
		);

		const created = await kernel.kernelSdk.domainObjects
			.get((await import("../../contracts")).Chats)!
			.methods.create({
				directory: projectDir,
				title: "Inspectable chat",
			});

		const inspection = kernel.kernelSdk.domainObjects.get(KiloConfigInspection)!;
		const snapshot = await inspection.methods.inspect({
			directory: projectDir,
			chatId: created.id,
		});

		expect(snapshot.serverStatus.status).toBe("ready");

		// Layer 2: User global config redacted
		expect(snapshot.userGlobal.exists).toBe(true);
		expect(snapshot.userGlobal.path).toBe(path.join(userConfigDir, "kilo.jsonc"));
		expect(snapshot.userGlobal.config).toEqual({
			permission: { edit: "ask" },
			mcp: {
				corp: {
					type: "remote",
					url: "https://mcp.corp.local",
					headers: { Authorization: REDACTED },
				},
			},
		});
		expect(snapshot.userGlobal.rawRedacted).not.toContain("secret-corp-token");

		// Layer 3: Project config redacted
		expect(snapshot.project?.exists).toBe(true);
		expect(snapshot.project?.config).toEqual({
			permission: { bash: "allow" },
			provider: {
				acme: { options: { apiKey: REDACTED, baseURL: "https://acme.example" } },
			},
		});
		expect(snapshot.project?.rawRedacted).not.toContain(fakeProjectKey);

		// Layer 4: KILO_CONFIG_DIR with ownership sidecar and preserved {env:...} placeholder
		expect(snapshot.configDir.exists).toBe(true);
		expect(snapshot.configDir.owners["permission:suggest"]).toBe("kilo.agent");
		expect(snapshot.configDir.owners["mcp:desktop"]).toBe("kilo.agent");
		expect(snapshot.configDir.config).toMatchObject({
			permission: { suggest: "deny" },
			mcp: {
				desktop: {
					url: "{env:KILO_DESKTOP_WEBMCP_URL}",
					headers: { Authorization: "Bearer {env:KILO_DESKTOP_WEBMCP_TOKEN}" },
				},
			},
		});

		// Layer 5: KILO_CONFIG_CONTENT live from running server
		expect(snapshot.inlineContent.source).toBe("live");
		expect(snapshot.inlineContent.config).toMatchObject({
			permission: {
				"bash*": { "tar *": "ask", "unzip *": "ask", "gzip *": "ask", "gunzip *": "ask" },
			},
		});

		// Live effective config from GET /config with secrets redacted before IPC
		expect(snapshot.liveConfig.status).toBe("loaded");
		expect(snapshot.liveConfig.config).toEqual({
			plugin: ["@kilocode/kilo-indexing"],
			mcp: {
				corp: {
					type: "remote",
					url: "https://mcp.corp.local",
					headers: { Authorization: REDACTED },
				},
			},
		});
		expect(snapshot.liveConfig.rawRedacted).not.toContain("live-secret-token");

		// Layer 6 live agents catalog from GET /agent scoped to the inspected directory
		expect(snapshot.agents).toEqual({
			status: "loaded",
			agents: [
				{
					name: "plan",
					displayName: "Plan",
					mode: "primary",
					native: true,
					permission: [
						{ permission: "*", pattern: "*", action: "deny" },
						{ permission: "edit", pattern: ".kilo/plans/*.md", action: "allow" },
					],
				},
			],
		});

		// Layer 7: Per-session permissions
		expect(snapshot.sessionPermission?.status).toBe("loaded");
		expect(snapshot.sessionPermission?.chatId).toBe(created.id);
		expect(snapshot.sessionPermission?.rules).toContainEqual({
			permission: "desktop_sample_run_action",
			pattern: "*",
			action: "ask",
		});

		// Live desktop tools catalog
		expect(snapshot.desktopTools).toContainEqual({
			key: "kilo.sample/run_action",
			pluginId: "kilo.sample",
			wireName: "desktop_sample_run_action",
			title: "Run action",
			approval: "ask",
			readOnly: false,
			destructive: true,
			requiresSignIn: false,
		});
	});

	it("handles unparseable config files without leaking raw contents", async () => {
		const { kernel, storage } = await bootAgent({ waitForServer: true });
		const userConfigDir = path.join(storage, "user-config");
		await mkdir(userConfigDir, { recursive: true });
		await writeFile(
			path.join(userConfigDir, "kilo.json"),
			'{ "apiKey": "sk-must-not-leak-in-error", invalid }',
		);

		const snapshot = await kernel.kernelSdk.domainObjects
			.get(KiloConfigInspection)!
			.methods.inspect(undefined);

		expect(snapshot.userGlobal.exists).toBe(true);
		expect(snapshot.userGlobal.config).toBeNull();
		expect(snapshot.userGlobal.rawRedacted).toBeNull();
		expect(snapshot.userGlobal.parseError).toBeTruthy();
		expect(snapshot.userGlobal.parseError).not.toContain("sk-must-not-leak-in-error");
	});

	it("rejects a non-absolute directory path", async () => {
		const { kernel } = await bootAgent({ waitForServer: true });
		const inspection = kernel.kernelSdk.domainObjects.get(KiloConfigInspection)!;

		await expect(inspection.methods.inspect({ directory: "relative/path" })).rejects.toThrow(
			/absolute/i,
		);
	});

	it("returns preview inline config and server-stopped session status when the server is stopped", async () => {
		const { kernel, server } = await bootAgent({ waitForServer: true });
		await server.stop();

		const snapshot = await kernel.kernelSdk.domainObjects
			.get(KiloConfigInspection)!
			.methods.inspect({ chatId: "ses_1" });

		expect(snapshot.serverStatus.status).toBe("stopped");
		expect(snapshot.inlineContent.source).toBe("preview");
		expect(snapshot.inlineContent.config).toMatchObject({
			permission: { "bash*": { "tar *": "ask" } },
		});
		expect(snapshot.liveConfig).toEqual({
			status: "server-stopped",
			config: null,
			rawRedacted: null,
		});
		expect(snapshot.agents).toEqual({
			status: "server-stopped",
			agents: [],
		});
		expect(snapshot.sessionPermission).toEqual({
			chatId: "ses_1",
			title: "ses_1",
			directory: null,
			status: "server-stopped",
			rules: [],
		});
	});

	it("refuses symlinks in a project config that resolve outside the workspace root", async () => {
		const outsideDir = await tempDir("kilo-outside-");
		const secretFile = path.join(outsideDir, "secret.json");
		await writeFile(secretFile, JSON.stringify({ secretNote: "must-never-be-read" }));

		const projectDir = await tempDir("kilo-symlink-proj-");
		await mkdir(path.join(projectDir, ".kilo"), { recursive: true });
		await symlink(secretFile, path.join(projectDir, ".kilo", "kilo.json"));

		const { kernel } = await bootAgent({ waitForServer: true });
		const snapshot = await kernel.kernelSdk.domainObjects
			.get(KiloConfigInspection)!
			.methods.inspect({ directory: projectDir });

		expect(snapshot.project?.config).toBeNull();
		expect(snapshot.project?.rawRedacted).toBeNull();
		expect(snapshot.project?.parseError).toMatch(/outside the workspace root/i);
	});

	it("merges coexisting project config files in ascending Kilo precedence order", async () => {
		const projectDir = await tempDir("kilo-multi-proj-");
		await mkdir(path.join(projectDir, ".kilo"), { recursive: true });
		await writeFile(
			path.join(projectDir, "kilo.json"),
			JSON.stringify({
				permission: { bash: "allow", edit: "ask" },
				instructions: ["ROOT.md"],
				model: "root/model",
			}),
		);
		await writeFile(
			path.join(projectDir, ".kilo", "kilo.jsonc"),
			JSON.stringify({
				permission: { edit: "deny" },
				instructions: ["ROOT.md", ".kilo/EXTRA.md"],
				model: "kilo/model",
			}),
		);

		const { kernel } = await bootAgent({ waitForServer: true });
		const snapshot = await kernel.kernelSdk.domainObjects
			.get(KiloConfigInspection)!
			.methods.inspect({ directory: projectDir });

		expect(snapshot.project?.path).toBe(path.join(projectDir, ".kilo", "kilo.jsonc"));
		expect(snapshot.project?.config).toEqual({
			permission: { bash: "allow", edit: "deny" },
			instructions: ["ROOT.md", ".kilo/EXTRA.md"],
			model: "kilo/model",
		});
	});

	it("refuses config files larger than the 1 MiB inspection limit", async () => {
		const dir = await tempDir("kilo-large-");
		const bigPath = path.join(dir, "kilo.json");
		await writeFile(bigPath, " ".repeat(MAX_CONFIG_FILE_BYTES + 16));

		const layer = await readRedactedConfigFile(bigPath);
		expect(layer.exists).toBe(true);
		expect(layer.config).toBeNull();
		expect(layer.rawRedacted).toBeNull();
		expect(layer.parseError).toMatch(/exceeds/i);
	});

	it("rejects unauthorized plugin callers and requires the developer flag for kilo.config-explorer", async () => {
		const otherPlugin = testPlugin("acme.other", {});
		const explorerPlugin = testPlugin("kilo.config-explorer", {});
		const devFlagPlugin = testPlugin("kilo.developer", {
			manifest: {
				contributes: {
					extensions: {
						"kernel/flag": [{ id: "developer", description: "Developer tools.", default: false }],
					},
				},
			},
		});

		const { kernel } = await bootAgent({
			plugins: [otherPlugin, explorerPlugin, devFlagPlugin],
			waitForServer: true,
		});

		const otherInspection = kernel.sdkFor("acme.other").domainObjects.get(KiloConfigInspection)!;
		await expect(otherInspection.methods.inspect(undefined)).rejects.toMatchObject({
			code: "PERMISSION_DENIED",
		});

		const explorerInspection = kernel
			.sdkFor("kilo.config-explorer")
			.domainObjects.get(KiloConfigInspection)!;
		await expect(explorerInspection.methods.inspect(undefined)).rejects.toMatchObject({
			code: "PERMISSION_DENIED",
		});
	});

	it("enforces the 1 MiB cap and isolates read errors on KILO_CONFIG_DIR/kilo.jsonc", async () => {
		const { kernel } = await bootAgent({ waitForServer: true });
		const inspection = kernel.kernelSdk.domainObjects.get(KiloConfigInspection)!;
		const baseline = await inspection.methods.inspect(undefined);
		const configFile = baseline.configDir.path;

		// Oversized KILO_CONFIG_DIR/kilo.jsonc returns a layer-level parseError instead of unbounded read
		await writeFile(configFile, " ".repeat(MAX_CONFIG_FILE_BYTES + 16));
		const oversized = await inspection.methods.inspect(undefined);
		expect(oversized.configDir.exists).toBe(true);
		expect(oversized.configDir.config).toBeNull();
		expect(oversized.configDir.parseError).toMatch(/exceeds/i);
		expect(oversized.inlineContent.config).toBeTruthy();

		// Unreadable KILO_CONFIG_DIR/kilo.jsonc (replaced by directory) returns a layer-level parseError
		const { rm } = await import("node:fs/promises");
		await rm(configFile, { force: true });
		await mkdir(configFile, { recursive: true });
		const unreadable = await inspection.methods.inspect(undefined);
		expect(unreadable.configDir.path).toBe(configFile);
		expect(unreadable.configDir.exists).toBe(true);
		expect(unreadable.configDir.config).toBeNull();
		expect(unreadable.configDir.parseError).toBe("Could not read configuration file.");
	});

	it("isolates live agent and config lookup failures without failing inspection", async () => {
		const chats = new FakeKiloChats();
		chats.failing.add("listAgents");
		chats.failing.add("getConfig");
		const { kernel } = await bootAgent({ chats, waitForServer: true });

		const snapshot = await kernel.kernelSdk.domainObjects
			.get(KiloConfigInspection)!
			.methods.inspect(undefined);

		expect(snapshot.agents).toMatchObject({
			status: "unavailable",
			agents: [],
		});
		expect(snapshot.agents.error).toBeTruthy();
		expect(snapshot.liveConfig).toMatchObject({
			status: "unavailable",
			config: null,
			rawRedacted: null,
		});
		expect(snapshot.liveConfig.error).toBeTruthy();
		expect(snapshot.inlineContent.config).toBeTruthy();
	});

	it("merges coexisting user-global files in Kilo load order and walks L3 ancestors up to the git root", async () => {
		const repoRoot = await tempDir("kilo-mono-");
		const subDir = path.join(repoRoot, "packages", "web");
		await mkdir(path.join(repoRoot, ".git"), { recursive: true });
		await mkdir(path.join(repoRoot, ".kilo"), { recursive: true });
		await mkdir(path.join(subDir, ".kilo"), { recursive: true });

		await writeFile(
			path.join(repoRoot, "kilo.json"),
			JSON.stringify({
				permission: { root_only: "allow", shared: "ask" },
				instructions: ["ROOT.md"],
			}),
		);
		await writeFile(
			path.join(subDir, ".kilo", "kilo.jsonc"),
			JSON.stringify({
				permission: { shared: "deny", sub_only: "allow" },
				instructions: ["SUB.md"],
			}),
		);

		const { kernel, storage } = await bootAgent({ waitForServer: true });
		const userConfigDir = path.join(storage, "user-config");
		await mkdir(userConfigDir, { recursive: true });
		await writeFile(
			path.join(userConfigDir, "config.json"),
			JSON.stringify({ permission: { from_cfg: "allow", override_me: "ask" } }),
		);
		await writeFile(
			path.join(userConfigDir, "kilo.json"),
			JSON.stringify({ permission: { from_kilo_json: "allow", override_me: "deny" } }),
		);
		await writeFile(
			path.join(userConfigDir, "kilo.jsonc"),
			JSON.stringify({ permission: { from_kilo_jsonc: "allow" } }),
		);
		await writeFile(
			path.join(userConfigDir, "opencode.json"),
			JSON.stringify({ permission: { from_oc_json: "allow" } }),
		);

		const snapshot = await kernel.kernelSdk.domainObjects
			.get(KiloConfigInspection)!
			.methods.inspect({ directory: subDir });

		// L2 merges all coexisting files in userConfigDirectory in Kilo's load order
		expect(snapshot.userGlobal.exists).toBe(true);
		expect(snapshot.userGlobal.files).toEqual([
			path.join(userConfigDir, "config.json"),
			path.join(userConfigDir, "kilo.json"),
			path.join(userConfigDir, "kilo.jsonc"),
			path.join(userConfigDir, "opencode.json"),
		]);
		expect(snapshot.userGlobal.config).toEqual({
			permission: {
				from_cfg: "allow",
				override_me: "deny",
				from_kilo_json: "allow",
				from_kilo_jsonc: "allow",
				from_oc_json: "allow",
			},
		});

		// L3 merges repo-root kilo.json -> nested subDir/.kilo/kilo.jsonc
		expect(snapshot.project?.exists).toBe(true);
		expect(snapshot.project?.files).toEqual([
			path.join(repoRoot, "kilo.json"),
			path.join(subDir, ".kilo", "kilo.jsonc"),
		]);
		expect(snapshot.project?.config).toEqual({
			permission: {
				root_only: "allow",
				shared: "deny",
				sub_only: "allow",
			},
			instructions: ["ROOT.md", "SUB.md"],
		});
	});

	it("blocks symlinks in a nested repo folder that escape into a sibling directory under the git root", async () => {
		const repoRoot = await tempDir("kilo-symlink-mono-");
		const subDir = path.join(repoRoot, "packages", "app");
		const siblingDir = path.join(repoRoot, "packages", "secrets");
		await mkdir(path.join(repoRoot, ".git"), { recursive: true });
		await mkdir(path.join(subDir, ".kilo"), { recursive: true });
		await mkdir(siblingDir, { recursive: true });
		const siblingSecret = path.join(siblingDir, "private.json");
		await writeFile(siblingSecret, JSON.stringify({ secretNote: "sibling-must-not-be-read" }));
		await symlink(siblingSecret, path.join(subDir, ".kilo", "kilo.json"));

		const { kernel } = await bootAgent({ waitForServer: true });
		const snapshot = await kernel.kernelSdk.domainObjects
			.get(KiloConfigInspection)!
			.methods.inspect({ directory: subDir });

		expect(snapshot.project?.exists).toBe(true);
		expect(snapshot.project?.config).toBeNull();
		expect(snapshot.project?.rawRedacted).toBeNull();
		expect(snapshot.project?.parseError).toMatch(/outside/i);
	});
});
