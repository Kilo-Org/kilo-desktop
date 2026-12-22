import { afterEach, describe, expect, it, vi } from "vitest";

import { KernelError, type PluginSdk } from "@kilo-desktop/kernel";
import { testPlugin } from "@kilo-desktop/kernel/testing";

import { AgentCatalog, KiloServer } from "../../contracts";
import { bootAgent, cleanUpAgents, eventually } from "../../test/agent/boot";
import { FakeKiloChats } from "../../test/agent/fake-kilo-chats";
import { mapAgentCatalog } from "./agent-catalog";

afterEach(async () => {
	vi.useRealTimers();
	await cleanUpAgents();
});

function consumerPlugin(id: string, onRegister: (sdk: PluginSdk) => void) {
	return testPlugin(id, {
		entry: {
			register: (sdk) => {
				onRegister(sdk);
			},
		},
	});
}

describe("mapAgentCatalog", () => {
	it("maps and sorts skills, commands, agents and mcp while omitting content, template, prompt, permission and options", () => {
		const longError = "X".repeat(600);
		const catalog = mapAgentCatalog(
			"/projects/app",
			{
				skills: [
					{
						name: "zebra-skill",
						location: "/skills/zebra/SKILL.md",
						content: "SENSITIVE SKILL BODY",
					},
					{
						name: "alpha-skill",
						description: "Alpha description",
						location: "/skills/alpha/SKILL.md",
						trusted: true,
						content: "ANOTHER SKILL BODY",
					},
				],
				commands: [
					{
						name: "review",
						template: "SECRET TEMPLATE $ARGUMENTS",
					},
					{
						name: "build",
						description: "Run build",
						source: "mcp",
						agent: "code",
						model: "anthropic/claude-sonnet",
						subtask: true,
						hints: ["target", "mode"],
						template: "BUILD TEMPLATE",
					},
				],
				agents: [
					{
						name: "plan",
						mode: "primary",
						prompt: "SECRET SYSTEM PROMPT",
						permission: [{ permission: "*", pattern: "*", action: "deny" }],
						options: { apiKey: "sk-secret" },
					},
					{
						name: "architect",
						displayName: "Architect",
						description: "Plans changes",
						mode: "all",
						source: "built-in",
						native: true,
						hidden: false,
						deprecated: true,
						model: { providerID: "anthropic", modelID: "claude-opus" },
						prompt: "ANOTHER PROMPT",
						permission: [],
						options: {},
					},
				],
				mcp: {
					zeta: { status: "failed", error: longError },
					alpha: { status: "connected" },
					beta: { status: "needs_auth", error: "OAuth expired" },
					gamma: { status: "disabled" },
					delta: { status: "needs_client_registration", error: "Register client" },
				},
			},
			12_345,
		);

		expect(catalog.directory).toBe("/projects/app");
		expect(catalog.computedAt).toBe(12_345);

		expect(catalog.skills).toEqual([
			{
				name: "alpha-skill",
				description: "Alpha description",
				location: "/skills/alpha/SKILL.md",
				trusted: true,
			},
			{
				name: "zebra-skill",
				description: null,
				location: "/skills/zebra/SKILL.md",
				trusted: null,
			},
		]);
		for (const skill of catalog.skills) {
			expect("content" in skill).toBe(false);
		}

		expect(catalog.commands).toEqual([
			{
				name: "build",
				description: "Run build",
				source: "mcp",
				agent: "code",
				model: "anthropic/claude-sonnet",
				subtask: true,
				hints: ["target", "mode"],
			},
			{
				name: "review",
				description: null,
				source: "command",
				agent: null,
				model: null,
				subtask: false,
				hints: [],
			},
		]);
		for (const command of catalog.commands) {
			expect("template" in command).toBe(false);
		}

		expect(catalog.agents).toEqual([
			{
				name: "architect",
				displayName: "Architect",
				description: "Plans changes",
				mode: "all",
				source: "built-in",
				native: true,
				hidden: false,
				deprecated: true,
				model: { providerID: "anthropic", modelID: "claude-opus" },
			},
			{
				name: "plan",
				displayName: null,
				description: null,
				mode: "primary",
				source: null,
				native: false,
				hidden: false,
				deprecated: false,
				model: null,
			},
		]);
		for (const agent of catalog.agents) {
			expect("prompt" in agent).toBe(false);
			expect("permission" in agent).toBe(false);
			expect("options" in agent).toBe(false);
		}

		expect(catalog.mcp.map((m) => m.name)).toEqual(["alpha", "beta", "delta", "gamma", "zeta"]);
		expect(catalog.mcp.find((m) => m.name === "alpha")).toEqual({
			name: "alpha",
			status: "connected",
			error: null,
		});
		const zeta = catalog.mcp.find((m) => m.name === "zeta");
		expect(zeta?.status).toBe("failed");
		expect(zeta?.error?.length).toBe(500);
		expect(zeta?.error?.endsWith("…")).toBe(true);
	});

	it("skips malformed non-array lists and non-object entries without throwing", () => {
		const catalog = mapAgentCatalog(
			null,
			{
				skills: [null, "bad", { name: "ok-skill", location: "/ok" }] as never,
				commands: "not-an-array" as never,
				agents: [undefined, 42, { name: "ok-agent", mode: "subagent" }] as never,
				mcp: null as never,
			},
			100,
		);

		expect(catalog.skills.map((s) => s.name)).toEqual(["ok-skill"]);
		expect(catalog.commands).toEqual([]);
		expect(catalog.agents.map((a) => a.name)).toEqual(["ok-agent"]);
		expect(catalog.mcp).toEqual([]);
	});
});

describe("kilo.core/agent-catalog domain object", () => {
	it("serves sanitized catalog to any plugin, scopes by directory, caches briefly and throws UNAVAILABLE when server is not ready", async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		const fakeChats = new FakeKiloChats();
		fakeChats.catalogData = {
			skills: [{ name: "global-skill", location: "/global/SKILL.md", content: "secret" }],
			commands: [],
			agents: [{ name: "code", mode: "primary", prompt: "hidden", permission: [], options: {} }],
			mcp: { docs: { status: "connected" } },
		};
		fakeChats.catalogByDirectory["/projects/app"] = {
			skills: [{ name: "repo-skill", location: "/projects/app/.kilo/SKILL.md", content: "secret" }],
			commands: [{ name: "deploy", source: "command", hints: [], template: "secret" }],
			agents: [],
			mcp: { github: { status: "needs_auth", error: "Sign in required" } },
		};

		let thirdPartySdk: PluginSdk | undefined;
		const booted = await bootAgent({
			chats: fakeChats,
			plugins: [
				consumerPlugin("kilo.session-info", (sdk) => {
					thirdPartySdk = sdk;
				}),
			],
		});
		await eventually(() => {
			expect(booted.coreSdk.domainObjects.get(KiloServer)?.getState().status).toBe("ready");
		});

		const catalogHandle = thirdPartySdk!.domainObjects.get(AgentCatalog)!;

		// No directory -> directory is null
		const globalCatalog = await catalogHandle.methods.catalog({});
		expect(globalCatalog.directory).toBeNull();
		expect(globalCatalog.skills.map((s) => s.name)).toEqual(["global-skill"]);
		expect("content" in globalCatalog.skills[0]!).toBe(false);
		expect("prompt" in globalCatalog.agents[0]!).toBe(false);

		// Scoped directory
		const dirCatalog = await catalogHandle.methods.catalog({ directory: "/projects/app" });
		expect(dirCatalog.directory).toBe("/projects/app");
		expect(dirCatalog.skills.map((s) => s.name)).toEqual(["repo-skill"]);
		expect(dirCatalog.mcp).toEqual([
			{ name: "github", status: "needs_auth", error: "Sign in required" },
		]);

		// Cached within short TTL
		await catalogHandle.methods.catalog({ directory: "/projects/app" });
		expect(fakeChats.reads.filter((r) => r === "catalog /projects/app").length).toBe(1);

		// Advancing past TTL refreshes
		await vi.advanceTimersByTimeAsync(5_001);
		await catalogHandle.methods.catalog({ directory: "/projects/app" });
		expect(fakeChats.reads.filter((r) => r === "catalog /projects/app").length).toBe(2);

		// mcp.tools.changed invalidates cached catalog immediately (well before the 5s TTL)
		fakeChats.catalogByDirectory["/projects/app"] = {
			...fakeChats.catalogByDirectory["/projects/app"]!,
			mcp: { github: { status: "connected" } },
		};
		const beforeInvalidation = Date.now();
		fakeChats.push({ type: "mcp.tools.changed", properties: {} });
		await vi.waitFor(
			async () => {
				const updated = await catalogHandle.methods.catalog({ directory: "/projects/app" });
				expect(updated.mcp).toEqual([{ name: "github", status: "connected", error: null }]);
			},
			{ timeout: 1_000 },
		);
		expect(Date.now() - beforeInvalidation).toBeLessThan(2_000);
		expect(fakeChats.reads.filter((r) => r === "catalog /projects/app").length).toBe(3);

		// Server stopped -> UNAVAILABLE
		await booted.server.stop();
		await eventually(() => {
			expect(booted.coreSdk.domainObjects.get(KiloServer)?.getState().status).toBe("stopped");
		});
		await expect(catalogHandle.methods.catalog({})).rejects.toSatisfy(
			(error: unknown) => error instanceof KernelError && error.code === "UNAVAILABLE",
		);
	});
});
