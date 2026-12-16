import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";

import { testPlugin } from "@kilo-desktop/kernel/testing";

import { KiloConfigInspection, Tool, defineTool } from "../../contracts";
import { bootAgent, cleanUpAgents, tempDir } from "../../test/agent/boot";
import { FakeKiloChats } from "../../test/agent/fake-kilo-chats";
import { REDACTED } from "./config-redaction";
import { resolveProjectConfigFile } from "./config-inspection";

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
		expect(snapshot.sessionPermission).toEqual({
			chatId: "ses_1",
			title: "ses_1",
			directory: null,
			status: "server-stopped",
			rules: [],
		});
	});
});
