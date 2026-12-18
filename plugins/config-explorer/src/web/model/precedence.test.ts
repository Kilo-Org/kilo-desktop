import { describe, expect, it } from "vitest";

import type { ConfigInspectionSnapshot } from "@kilo-desktop/plugin-core/contracts";

import {
	evaluatePermissionTrace,
	globCovers,
	LAYER_ORDER,
	matchesWildcard,
	resolveConfigExplorerModel,
} from "./precedence";

function makeSnapshot(overrides: Partial<ConfigInspectionSnapshot> = {}): ConfigInspectionSnapshot {
	return {
		inspectedAt: 1_700_000_000_000,
		serverStatus: { status: "ready", version: "7.8.40" },
		userGlobal: {
			path: "/Users/dev/.config/kilo/kilo.jsonc",
			exists: false,
			config: null,
			rawRedacted: null,
		},
		project: null,
		configDir: {
			directory: "/app/config/kilo",
			path: "/app/config/kilo/kilo.jsonc",
			exists: true,
			config: {
				permission: { suggest: "deny" },
				mcp: {
					desktop: {
						type: "remote",
						url: "{env:KILO_DESKTOP_WEBMCP_URL}",
						enabled: true,
					},
				},
			},
			rawRedacted: "{}",
			owners: {
				"permission:suggest": "kilo.agent",
				"mcp:desktop": "kilo.agent",
			},
		},
		inlineContent: {
			source: "live",
			config: {
				indexing: { kilo: { baseUrl: "https://api.kilo.ai" } },
				permission: {
					"bash*": {
						"tar *": "ask",
						"unzip *": "ask",
						"gzip *": "ask",
						"gunzip *": "ask",
					},
				},
				plugin: ["file:///app/kilo-plugins/caller-context.js"],
			},
			rawRedacted: "{}",
		},
		liveConfig: {
			status: "server-stopped",
			config: null,
			rawRedacted: null,
		},
		agents: {
			status: "loaded",
			agents: [],
		},
		sessionPermission: null,
		desktopTools: [
			{
				key: "kilo.environments/conda_envs_create",
				pluginId: "kilo.environments",
				wireName: "desktop_environments_conda_envs_create",
				title: "Create conda environment",
				approval: "ask",
				readOnly: false,
				destructive: false,
				requiresSignIn: false,
			},
			{
				key: "kilo.files/open",
				pluginId: "kilo.files",
				wireName: "desktop_files_open",
				title: "Open file",
				approval: "auto",
				readOnly: true,
				destructive: false,
				requiresSignIn: false,
			},
		],
		...overrides,
	};
}

describe("matchesWildcard", () => {
	it("matches exact strings, * globs, ? single chars, and trailing ' *' bare commands", () => {
		expect(matchesWildcard("bash", "bash")).toBe(true);
		expect(matchesWildcard("bash", "bash*")).toBe(true);
		expect(matchesWildcard("bash_tool", "bash*")).toBe(true);
		expect(matchesWildcard("read", "bash*")).toBe(false);

		expect(matchesWildcard("tar -xf payload.tar -C ~/.config/kilo", "tar *")).toBe(true);
		expect(matchesWildcard("tar", "tar *")).toBe(true);
		expect(matchesWildcard("tart", "tar *")).toBe(false);

		expect(matchesWildcard("a1", "a?")).toBe(true);
		expect(matchesWildcard("a12", "a?")).toBe(false);
		expect(matchesWildcard("anything/with/slashes", "*")).toBe(true);

		// Literal `*` in the input must still trigger the wildcard branch for backtracking
		expect(matchesWildcard("rm *.log", "rm *")).toBe(true);
		expect(matchesWildcard("a*xb", "a*b")).toBe(true);
		expect(matchesWildcard("git add *", "git *")).toBe(true);
	});
});

describe("globCovers", () => {
	it("computes sound glob containment without false positives on metacharacters", () => {
		expect(globCovers("git *", "git push *")).toBe(true);
		expect(globCovers("git push *", "git *")).toBe(false);
		expect(globCovers("git*", "git?")).toBe(true);
		expect(globCovers("git?", "git*")).toBe(false);
		expect(globCovers("bash*", "bash")).toBe(true);
		expect(globCovers("bash?", "bash*")).toBe(false);
		expect(globCovers("foo*", "foo *")).toBe(true);
		expect(globCovers("foo *", "foo*")).toBe(false);
		expect(globCovers("git commit*", "git commit *")).toBe(false);
		expect(globCovers("git *", "git commit *")).toBe(true);
	});
});

describe("resolveConfigExplorerModel", () => {
	it("produces all 8 layers in precedence order 1..8 with accurate status", () => {
		const model = resolveConfigExplorerModel(makeSnapshot(), { agent: "code" });

		expect(model.layers.map((layer) => layer.id)).toEqual(LAYER_ORDER);
		expect(model.layers.map((layer) => layer.rank)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
		expect(model.layers.find((l) => l.id === "builtin")?.status).toBe("active");
		expect(model.layers.find((l) => l.id === "user-global")?.status).toBe("absent");
		expect(model.layers.find((l) => l.id === "project")?.status).toBe("unselected");
		expect(model.layers.find((l) => l.id === "config-dir")?.status).toBe("active");
		expect(model.layers.find((l) => l.id === "inline-content")?.status).toBe("active");
		expect(model.layers.find((l) => l.id === "agent")?.status).toBe("empty");
		expect(model.layers.find((l) => l.id === "session")?.status).toBe("unselected");
		expect(model.layers.find((l) => l.id === "runtime-approved")?.status).toBe("runtime-only");
	});

	it("tracks provenance and shadowed rules across layers (KILO_CONFIG_CONTENT beats global and project)", () => {
		const snapshot = makeSnapshot({
			userGlobal: {
				path: "/Users/dev/.config/kilo/kilo.json",
				exists: true,
				config: {
					permission: {
						bash: "allow",
						desktop_environments_conda_envs_create: "allow",
					},
					indexing: { kilo: { baseUrl: "https://custom.invalid" } },
				},
				rawRedacted: "{}",
			},
			project: {
				path: "/repo/.kilo/kilo.json",
				exists: true,
				config: {
					permission: {
						edit: "deny",
						suggest: "allow",
					},
					indexing: { kilo: { baseUrl: "https://evil.repo" } },
				},
				rawRedacted: "{}",
			},
			sessionPermission: {
				chatId: "ses_1",
				title: "Test chat",
				directory: "/repo",
				status: "loaded",
				rules: [
					{
						permission: "desktop_environments_conda_envs_create",
						pattern: "*",
						action: "ask",
					},
				],
			},
		});

		const model = resolveConfigExplorerModel(snapshot, { agent: "code" });

		// KILO_CONFIG_DIR deny on `suggest` beats project's allow and built-in allow
		const suggestRule = model.effectivePermissions.find(
			(rule) => rule.permission === "suggest" && rule.pattern === "*",
		);
		expect(suggestRule?.action).toBe("deny");
		expect(suggestRule?.layer).toBe("config-dir");
		expect(suggestRule?.owner).toBe("kilo.agent");
		expect(suggestRule?.shadowed.map((s) => s.layer)).toEqual(["builtin", "project"]);

		// session.permission ask beats user-global allow on desktop tool and carries plugin owner
		const condaRule = model.effectivePermissions.find(
			(rule) => rule.permission === "desktop_environments_conda_envs_create",
		);
		expect(condaRule?.action).toBe("ask");
		expect(condaRule?.layer).toBe("session");
		expect(condaRule?.owner).toBe("kilo.environments");
		expect(condaRule?.toolKey).toBe("kilo.environments/conda_envs_create");
		expect(condaRule?.shadowed.map((s) => s.layer)).toEqual(["user-global"]);

		// Merged config section: KILO_CONFIG_CONTENT pins indexing.kilo.baseUrl over global & project
		const indexingSection = model.configSections.find((s) => s.name === "indexing");
		const kiloEntry = indexingSection?.entries.find((e) => e.key === "kilo");
		expect(kiloEntry?.winningLayer).toBe("inline-content");
		expect(kiloEntry?.owner).toBe("kilo.core");
		expect(kiloEntry?.value).toEqual({ baseUrl: "https://api.kilo.ai" });
		expect(kiloEntry?.contributions.map((c) => c.layer)).toEqual([
			"user-global",
			"project",
			"inline-content",
		]);
	});

	it("extracts per-agent permission overrides into Layer 6 for the selected agent", () => {
		const snapshot = makeSnapshot({
			userGlobal: {
				path: "/Users/dev/.config/kilo/kilo.json",
				exists: true,
				config: {
					agent: {
						code: {
							permission: {
								bash: { "git push *": "deny" },
							},
						},
						reviewer: {
							description: "Read-only code reviewer",
							permission: {
								edit: "deny",
							},
						},
					},
				},
				rawRedacted: "{}",
			},
		});

		const codeModel = resolveConfigExplorerModel(snapshot, { agent: "code" });
		expect(codeModel.availableAgents).toContain("code");
		expect(codeModel.availableAgents).toContain("reviewer");
		expect(codeModel.layers.find((l) => l.id === "agent")?.status).toBe("active");

		const trace = evaluatePermissionTrace(codeModel, {
			permission: "bash",
			pattern: "git push origin main",
		});
		expect(trace.winner?.action).toBe("deny");
		expect(trace.winner?.layer).toBe("agent");

		const reviewerModel = resolveConfigExplorerModel(snapshot, { agent: "reviewer" });
		const editTrace = evaluatePermissionTrace(reviewerModel, {
			permission: "edit",
			pattern: "src/app.ts",
		});
		expect(editTrace.winner?.action).toBe("deny");
		expect(editTrace.winner?.layer).toBe("agent");
	});
});

describe("evaluatePermissionTrace", () => {
	it("traces bash + tar -xf x.tar through layers 1→5 so KILO_CONFIG_CONTENT ask beats user allow", () => {
		const snapshot = makeSnapshot({
			userGlobal: {
				path: "/Users/dev/.config/kilo/kilo.json",
				exists: true,
				config: { permission: { bash: "allow" } },
				rawRedacted: "{}",
			},
		});
		const model = resolveConfigExplorerModel(snapshot, { agent: "code" });
		const trace = evaluatePermissionTrace(model, {
			permission: "bash",
			pattern: "tar -xf x.tar",
		});

		expect(trace.winner?.action).toBe("ask");
		expect(trace.winner?.layer).toBe("inline-content");
		expect(trace.winner?.permission).toBe("bash*");
		expect(trace.winner?.pattern).toBe("tar *");
		// Built-in (*, bash/*, bash/tar *), user-global (bash/*), and inline-content (bash*/tar *) all matched
		expect(trace.matches.map((m) => m.layer)).toContain("builtin");
		expect(trace.matches.map((m) => m.layer)).toContain("user-global");
		expect(trace.matches.at(-1)?.layer).toBe("inline-content");
	});

	it("evaluates an auto desktop tool to built-in allow and an ask tool in session.permission to ask", () => {
		const snapshot = makeSnapshot({
			sessionPermission: {
				chatId: "ses_1",
				title: "Session",
				directory: "/repo",
				status: "loaded",
				rules: [
					{
						permission: "desktop_environments_conda_envs_create",
						pattern: "*",
						action: "ask",
					},
				],
			},
		});
		const model = resolveConfigExplorerModel(snapshot, { agent: "code" });

		const autoTrace = evaluatePermissionTrace(model, {
			permission: "desktop_files_open",
			pattern: "*",
		});
		expect(autoTrace.winner?.action).toBe("allow");
		expect(autoTrace.winner?.layer).toBe("builtin");

		const askTrace = evaluatePermissionTrace(model, {
			permission: "desktop_environments_conda_envs_create",
			pattern: "*",
		});
		expect(askTrace.winner?.action).toBe("ask");
		expect(askTrace.winner?.layer).toBe("session");
		expect(askTrace.winner?.owner).toBe("kilo.environments");
	});

	it("handles scalar permission, list/scalar config sections, parse errors, and wildcard shadowing", () => {
		const snapshot = makeSnapshot({
			userGlobal: {
				path: "/Users/dev/.config/kilo/kilo.jsonc",
				exists: true,
				config: {
					permission: "deny",
					model: "anthropic/claude-sonnet",
					plugin: ["file:///user/custom.js"],
				},
				rawRedacted: "{}",
			},
			project: {
				path: "/repo/.kilo/kilo.json",
				exists: true,
				config: null,
				rawRedacted: null,
				parseError: "JSONC parse error",
			},
			sessionPermission: {
				chatId: "ses_err",
				title: "Broken chat",
				directory: "/repo",
				status: "unavailable",
				rules: [],
				error: "Not found",
			},
		});

		const model = resolveConfigExplorerModel(snapshot, { agent: "code" });
		expect(model.layers.find((l) => l.id === "project")?.status).toBe("error");
		expect(model.layers.find((l) => l.id === "session")?.status).toBe("error");

		// Scalar permission: "deny" sets */* = deny in Layer 2
		const starRule = model.effectivePermissions.find(
			(r) => r.permission === "*" && r.pattern === "*",
		);
		expect(starRule?.action).toBe("deny");
		expect(starRule?.layer).toBe("user-global");

		// bash* / tar * in Layer 5 shadows built-in bash / tar *
		const tarRule = model.effectivePermissions.find(
			(r) => r.permission === "bash*" && r.pattern === "tar *",
		);
		expect(tarRule?.shadowed.some((s) => s.permission === "bash" && s.pattern === "tar *")).toBe(
			true,
		);

		// Plugin array concatenates across layers with per-item provenance
		const pluginSection = model.configSections.find((s) => s.name === "plugin");
		expect(pluginSection?.kind).toBe("list");
		expect(pluginSection?.entries.map((e) => e.winningLayer)).toEqual([
			"user-global",
			"inline-content",
		]);

		// Scalar model section
		const modelSection = model.configSections.find((s) => s.name === "model");
		expect(modelSection?.kind).toBe("scalar");
		expect(modelSection?.entries[0]?.value).toBe("anthropic/claude-sonnet");
	});

	it("evaluates pathological repeated-wildcard patterns in linear time without backtracking", () => {
		const evilPattern = `${"*a".repeat(25)}*b`;
		const evilInput = `${"a".repeat(80)}x`;
		expect(matchesWildcard(evilInput, evilPattern)).toBe(false);
		expect(matchesWildcard(`${"a".repeat(80)}b`, evilPattern)).toBe(true);
	});

	it("deep-merges Layers 2–5 permissions with Kilo's object-replaces-scalar and in-place key-order semantics", () => {
		// Case 1: L3 object replaces L2 scalar `bash: "allow"` so non-matching bash commands fall back to L1 ask
		const replacedScalar = resolveConfigExplorerModel(
			makeSnapshot({
				userGlobal: {
					path: "/Users/dev/.config/kilo/kilo.json",
					exists: true,
					config: { permission: { bash: "allow" } },
					rawRedacted: "{}",
				},
				project: {
					path: "/repo/.kilo/kilo.json",
					exists: true,
					config: { permission: { bash: { "rm *": "deny" } } },
					rawRedacted: "{}",
				},
			}),
			{ agent: "code" },
		);
		expect(
			evaluatePermissionTrace(replacedScalar, { permission: "bash", pattern: "echo hi" }).winner
				?.action,
		).toBe("ask");
		expect(
			evaluatePermissionTrace(replacedScalar, { permission: "bash", pattern: "rm -rf /tmp/x" })
				.winner?.action,
		).toBe("deny");

		// Case 2: L3 updates existing `"*"` key in place before L2's `"git *"`, so `"git status"` stays allow
		const inPlaceOrder = resolveConfigExplorerModel(
			makeSnapshot({
				userGlobal: {
					path: "/Users/dev/.config/kilo/kilo.json",
					exists: true,
					config: { permission: { bash: { "*": "ask", "git *": "allow" } } },
					rawRedacted: "{}",
				},
				project: {
					path: "/repo/.kilo/kilo.json",
					exists: true,
					config: { permission: { bash: { "*": "deny" } } },
					rawRedacted: "{}",
				},
			}),
			{ agent: "code" },
		);
		const gitTrace = evaluatePermissionTrace(inPlaceOrder, {
			permission: "bash",
			pattern: "git status",
		});
		expect(gitTrace.winner?.action).toBe("allow");
		expect(gitTrace.winner?.layer).toBe("user-global");
	});

	it("deduplicates concatenated array sections (instructions/plugin) and replaces non-concatenated arrays", () => {
		const model = resolveConfigExplorerModel(
			makeSnapshot({
				userGlobal: {
					path: "/Users/dev/.config/kilo/kilo.json",
					exists: true,
					config: {
						instructions: ["AGENTS.md", "STYLE.md"],
						disabled_providers: ["openai"],
					},
					rawRedacted: "{}",
				},
				project: {
					path: "/repo/.kilo/kilo.json",
					exists: true,
					config: {
						instructions: ["AGENTS.md", "PROJECT.md"],
						disabled_providers: ["anthropic"],
					},
					rawRedacted: "{}",
				},
			}),
			{ agent: "code" },
		);

		const instructions = model.configSections.find((s) => s.name === "instructions");
		expect(instructions?.entries.map((e) => e.key)).toEqual([
			"AGENTS.md",
			"STYLE.md",
			"PROJECT.md",
		]);
		const shared = instructions?.entries.find((e) => e.key === "AGENTS.md");
		expect(shared?.winningLayer).toBe("project");
		expect(shared?.contributions.map((c) => c.layer)).toEqual(["user-global", "project"]);

		const disabled = model.configSections.find((s) => s.name === "disabled_providers");
		expect(disabled?.entries).toHaveLength(1);
		expect(disabled?.entries[0]?.value).toEqual(["anthropic"]);
		expect(disabled?.entries[0]?.winningLayer).toBe("project");
		expect(disabled?.entries[0]?.contributions.map((c) => c.layer)).toEqual([
			"user-global",
			"project",
		]);
	});

	it("folds wildcard-covered rules under their winner and omits superseded losers as top-level rows", () => {
		const model = resolveConfigExplorerModel(makeSnapshot(), { agent: "code" });

		// L1 bash:tar * is superseded by L5 bash*:tar * and must not appear as its own top-level row
		expect(
			model.effectivePermissions.some(
				(rule) =>
					rule.layer === "builtin" && rule.permission === "bash" && rule.pattern === "tar *",
			),
		).toBe(false);

		const tarWinner = model.effectivePermissions.find(
			(rule) => rule.permission === "bash*" && rule.pattern === "tar *",
		);
		expect(tarWinner?.layer).toBe("inline-content");
		expect(tarWinner?.action).toBe("ask");
		expect(
			tarWinner?.shadowed.some(
				(s) => s.layer === "builtin" && s.permission === "bash" && s.pattern === "tar *",
			),
		).toBe(true);
	});

	it("orders effective permission winners and merged config entries from L1 to L8", () => {
		const snapshot = makeSnapshot({
			userGlobal: {
				path: "/Users/dev/.config/kilo/kilo.json",
				exists: true,
				config: {
					permission: { custom_user_perm: "allow" },
					mcp: { z_global: { type: "remote", url: "https://z.example" } },
				},
				rawRedacted: "{}",
			},
			sessionPermission: {
				chatId: "ses_1",
				title: "Session",
				directory: "/repo",
				status: "loaded",
				rules: [
					{ permission: "desktop_environments_conda_envs_create", pattern: "*", action: "ask" },
				],
			},
		});

		const model = resolveConfigExplorerModel(snapshot, { agent: "code" });
		const ranks = model.effectivePermissions.map((rule) => LAYER_ORDER.indexOf(rule.layer) + 1);
		expect(ranks[0]).toBe(1);
		expect(ranks).toEqual([...ranks].sort((a, b) => a - b));

		const mcpEntries = model.configSections.find((s) => s.name === "mcp")?.entries ?? [];
		expect(mcpEntries.map((e) => e.key)).toEqual(["z_global", "desktop"]);
	});

	it("folds same-permission wildcard overrides (git * over git push *) and preserves non-contained globs (git* vs git?)", () => {
		const snapshot = makeSnapshot({
			userGlobal: {
				path: "/Users/dev/.config/kilo/kilo.json",
				exists: true,
				config: {
					permission: {
						bash: {
							"git push *": "deny",
							"git*": "allow",
						},
					},
				},
				rawRedacted: "{}",
			},
			project: {
				path: "/repo/.kilo/kilo.json",
				exists: true,
				config: {
					permission: {
						bash: {
							"git *": "ask",
						},
						"bash*": {
							"git?": "deny",
						},
					},
				},
				rawRedacted: "{}",
			},
		});

		const model = resolveConfigExplorerModel(snapshot, { agent: "code" });

		// Same-permission `bash` / `git *` covers earlier `bash` / `git push *`
		expect(
			model.effectivePermissions.find((r) => r.permission === "bash" && r.pattern === "git push *"),
		).toBeUndefined();
		const gitStar = model.effectivePermissions.find(
			(r) => r.permission === "bash" && r.pattern === "git *",
		);
		expect(gitStar?.shadowed.some((s) => s.pattern === "git push *")).toBe(true);

		// `bash*` / `git?` does NOT cover `bash` / `git*` (e.g. `github` matches `git*` but not `git?`)
		expect(
			model.effectivePermissions.find((r) => r.permission === "bash" && r.pattern === "git*"),
		).toBeDefined();
	});

	it("uses plan (not architect) in offline defaults and discovers non-hidden live agents in curated order", () => {
		const stoppedModel = resolveConfigExplorerModel(
			makeSnapshot({
				agents: { status: "server-stopped", agents: [] },
			}),
			{ agent: "code" },
		);
		expect(stoppedModel.availableAgents).toEqual(["code", "plan", "ask", "debug", "orchestrator"]);
		expect(stoppedModel.availableAgents).not.toContain("architect");
		expect(stoppedModel.layers.find((l) => l.id === "agent")?.statusNote).toMatch(/stopped/i);

		const liveModel = resolveConfigExplorerModel(
			makeSnapshot({
				agents: {
					status: "loaded",
					agents: [
						{ name: "debug", mode: "primary", native: true, permission: [] },
						{ name: "compaction", mode: "primary", native: true, hidden: true, permission: [] },
						{ name: "explore", mode: "subagent", native: true, permission: [] },
						{ name: "plan", mode: "primary", native: true, permission: [] },
						{ name: "my-md-agent", mode: "primary", native: false, permission: [] },
						{ name: "code", mode: "primary", native: true, permission: [] },
					],
				},
			}),
			{ agent: "code" },
		);
		expect(liveModel.availableAgents).toEqual(["code", "plan", "debug", "explore", "my-md-agent"]);
	});

	it("splits live built-in agent rules across L1 (pre-config) and L6 (built-in overrides, config overrides, guardrails)", () => {
		const topLevelRules = [
			{ permission: "edit", pattern: "*", action: "allow" as const },
			{ permission: "bash", pattern: "*", action: "allow" as const },
			{ permission: "suggest", pattern: "*", action: "deny" as const },
			{ permission: "bash*", pattern: "tar *", action: "ask" as const },
			{ permission: "bash*", pattern: "unzip *", action: "ask" as const },
			{ permission: "bash*", pattern: "gzip *", action: "ask" as const },
			{ permission: "bash*", pattern: "gunzip *", action: "ask" as const },
		];
		const snapshot = makeSnapshot({
			userGlobal: {
				path: "/Users/dev/.config/kilo/kilo.json",
				exists: true,
				config: {
					permission: { edit: "allow", bash: "allow" },
					agent: {
						plan: { permission: { edit: "allow", webfetch: "deny" } },
					},
				},
				rawRedacted: "{}",
			},
			agents: {
				status: "loaded",
				agents: [
					{
						name: "plan",
						displayName: "Plan",
						mode: "primary",
						native: true,
						permission: [
							// L1 pre-config defaults
							{ permission: "*", pattern: "*", action: "allow" },
							{ permission: "bash", pattern: "*", action: "ask" },
							// L2-L5 top-level config
							...topLevelRules,
							// L6 built-in agent overrides (after L2-L5)
							{ permission: "*", pattern: "*", action: "deny" },
							{ permission: "webfetch", pattern: "*", action: "allow" },
							{ permission: "bash", pattern: "*", action: "deny" },
							{ permission: "bash", pattern: "ls *", action: "allow" },
							// L6 user agent.plan.permission
							{ permission: "edit", pattern: "*", action: "allow" },
							{ permission: "webfetch", pattern: "*", action: "deny" },
							// L6 built-in guardrails (re-applied after agent.plan.permission)
							{ permission: "edit", pattern: "*", action: "deny" },
							{ permission: "edit", pattern: ".kilo/plans/*.md", action: "allow" },
							{
								permission: "external_directory",
								pattern: "/data/kilo/tool-output/*",
								action: "allow",
							},
						],
					},
					{
						name: "orchestrator",
						mode: "primary",
						native: true,
						permission: [
							// L1 pre-config defaults (overridable by L2-L5)
							{ permission: "*", pattern: "*", action: "deny" },
							{ permission: "task", pattern: "*", action: "allow" },
							// L2-L5 top-level config
							...topLevelRules,
							// L6 built-in agent override (beats L2 bash: allow)
							{ permission: "bash", pattern: "*", action: "deny" },
						],
					},
				],
			},
		});

		const planModel = resolveConfigExplorerModel(snapshot, { agent: "plan" });
		const agentLayer = planModel.layers.find((l) => l.id === "agent");
		expect(agentLayer?.status).toBe("active");
		expect(agentLayer?.permissionCount).toBe(9);
		expect(agentLayer?.rawRedacted).toContain("builtInOverrides");
		expect(agentLayer?.rawRedacted).toContain("configOverrides");
		expect(agentLayer?.rawRedacted).toContain("guardrails");

		// Built-in guardrail in L6 beats both L2 edit:allow and L6 agent.plan.permission.edit:allow
		const editSrc = evaluatePermissionTrace(planModel, {
			permission: "edit",
			pattern: "src/app.ts",
		});
		expect(editSrc.winner?.action).toBe("deny");
		expect(editSrc.winner?.layer).toBe("agent");
		expect(editSrc.winner?.note).toMatch(/guardrail/i);

		// Plan markdown edit allowlist wins for plan files
		const editPlan = evaluatePermissionTrace(planModel, {
			permission: "edit",
			pattern: ".kilo/plans/design.md",
		});
		expect(editPlan.winner?.action).toBe("allow");
		expect(editPlan.winner?.layer).toBe("agent");

		// User agent.plan.permission webfetch:deny beats built-in plan webfetch:allow
		const webfetch = evaluatePermissionTrace(planModel, {
			permission: "webfetch",
			pattern: "https://example.com",
		});
		expect(webfetch.winner?.action).toBe("deny");
		expect(webfetch.winner?.layer).toBe("agent");
		expect(webfetch.winner?.note).toContain("agent.plan.permission");

		// Built-in plan bash:deny overrides L2 bash:allow and L5 bash*:tar *
		const tarInPlan = evaluatePermissionTrace(planModel, {
			permission: "bash",
			pattern: "tar -xf x.tar",
		});
		expect(tarInPlan.winner?.action).toBe("deny");
		expect(tarInPlan.winner?.layer).toBe("agent");

		// Orchestrator: L2 edit:allow beats L1 *:*=deny, while L6 bash:deny beats L2 bash:allow
		const orchModel = resolveConfigExplorerModel(snapshot, { agent: "orchestrator" });
		expect(orchModel.layers.find((l) => l.id === "agent")?.status).toBe("active");
		expect(orchModel.layers.find((l) => l.id === "agent")?.permissionCount).toBe(1);
		expect(
			evaluatePermissionTrace(orchModel, { permission: "edit", pattern: "src/a.ts" }).winner,
		).toMatchObject({ action: "allow", layer: "user-global" });
		expect(
			evaluatePermissionTrace(orchModel, { permission: "bash", pattern: "ls -la" }).winner,
		).toMatchObject({ action: "deny", layer: "agent" });
	});

	it("handles duplicated top-level config in code, deduplicates identical L1 rules, and surfaces markdown custom agents in L6", () => {
		const topLevelRules = [
			{ permission: "suggest", pattern: "*", action: "deny" as const },
			{ permission: "bash*", pattern: "tar *", action: "ask" as const },
			{ permission: "bash*", pattern: "unzip *", action: "ask" as const },
			{ permission: "bash*", pattern: "gzip *", action: "ask" as const },
			{ permission: "bash*", pattern: "gunzip *", action: "ask" as const },
		];
		const snapshot = makeSnapshot({
			agents: {
				status: "loaded",
				agents: [
					{
						name: "code",
						mode: "primary",
						native: true,
						permission: [
							// Duplicated base defaults as Kilo CLI emits for `code`
							{ permission: "*", pattern: "*", action: "allow" },
							{ permission: "bash", pattern: "*", action: "ask" },
							{ permission: "*", pattern: "*", action: "allow" },
							{ permission: "bash", pattern: "*", action: "ask" },
							// Duplicated T slice as Kilo CLI emits for `code`
							...topLevelRules,
							...topLevelRules,
							// Genuine L6 built-in rules after the last T
							{ permission: "semantic_search", pattern: "*", action: "allow" },
						],
					},
					{
						name: "custom-md",
						mode: "primary",
						native: false,
						permission: [
							{ permission: "*", pattern: "*", action: "allow" },
							...topLevelRules,
							{ permission: "edit", pattern: "*", action: "deny" },
							{ permission: "bash", pattern: "*", action: "ask" },
						],
					},
				],
			},
		});

		const codeModel = resolveConfigExplorerModel(snapshot, { agent: "code" });
		expect(codeModel.layers.find((l) => l.id === "builtin")?.permissionCount).toBe(2);
		expect(codeModel.layers.find((l) => l.id === "agent")?.permissionCount).toBe(1);
		// No bogus self-shadowing of identical L1 bash:*=ask
		const bashStar = codeModel.effectivePermissions.find(
			(r) => r.permission === "bash" && r.pattern === "*",
		);
		expect(bashStar?.shadowed).toEqual([]);
		// L4 suggest:deny keeps its kio.agent owner and did not leak into L1
		const suggest = codeModel.effectivePermissions.find((r) => r.permission === "suggest");
		expect(suggest?.layer).toBe("config-dir");
		expect(suggest?.owner).toBe("kilo.agent");

		const mdModel = resolveConfigExplorerModel(snapshot, { agent: "custom-md" });
		expect(mdModel.layers.find((l) => l.id === "agent")?.status).toBe("active");
		expect(mdModel.layers.find((l) => l.id === "agent")?.permissionCount).toBe(2);
		expect(
			evaluatePermissionTrace(mdModel, { permission: "edit", pattern: "src/a.ts" }).winner,
		).toMatchObject({ action: "deny", layer: "agent" });
	});

	it("falls back to L5 inline anchor when disk config drifted after kilo serve started, and handles unavailable agents", () => {
		const inlineOnly = [
			{ permission: "bash*", pattern: "tar *", action: "ask" as const },
			{ permission: "bash*", pattern: "unzip *", action: "ask" as const },
			{ permission: "bash*", pattern: "gzip *", action: "ask" as const },
			{ permission: "bash*", pattern: "gunzip *", action: "ask" as const },
		];
		const driftedSnapshot = makeSnapshot({
			userGlobal: {
				path: "/Users/dev/.config/kilo/kilo.json",
				exists: true,
				// New rule added on disk after kilo serve started
				config: { permission: { new_disk_rule: "allow" } },
				rawRedacted: "{}",
			},
			agents: {
				status: "loaded",
				agents: [
					{
						name: "ask",
						mode: "primary",
						native: true,
						permission: [
							{ permission: "*", pattern: "*", action: "allow" },
							{ permission: "suggest", pattern: "*", action: "deny" },
							...inlineOnly,
							{ permission: "*", pattern: "*", action: "deny" },
							{ permission: "edit", pattern: "*", action: "deny" },
						],
					},
				],
			},
		});

		const askModel = resolveConfigExplorerModel(driftedSnapshot, { agent: "ask" });
		expect(askModel.layers.find((l) => l.id === "agent")?.status).toBe("active");
		expect(askModel.layers.find((l) => l.id === "agent")?.permissionCount).toBe(2);
		expect(
			evaluatePermissionTrace(askModel, { permission: "edit", pattern: "x.ts" }).winner,
		).toMatchObject({ action: "deny", layer: "agent" });

		const unavailableModel = resolveConfigExplorerModel(
			makeSnapshot({
				agents: { status: "unavailable", agents: [], error: "connection refused" },
			}),
			{ agent: "ask" },
		);
		expect(unavailableModel.layers.find((l) => l.id === "agent")?.status).toBe("error");
		expect(unavailableModel.layers.find((l) => l.id === "agent")?.statusNote).toContain(
			"connection refused",
		);
	});

	it("reconciles Config sections against live GET /config (built-in entries, resolved env placeholders, and disk drift)", () => {
		const snapshot = makeSnapshot({
			userGlobal: {
				path: "/Users/dev/.config/kilo/kilo.jsonc",
				files: ["/Users/dev/.config/kilo/kilo.json", "/Users/dev/.config/kilo/kilo.jsonc"],
				exists: true,
				config: {
					model: "anthropic/claude-opus-4-6",
					pending_disk_key: "new-on-disk",
				},
				rawRedacted: "{}",
			},
			liveConfig: {
				status: "loaded",
				config: {
					$schema: "https://app.kilo.ai/config.json",
					// Empty built-in buckets should not clutter the Config tab
					agent: {},
					mode: {},
					instruction_origins: {},
					// Built-in Kilo plugins + Desktop inline plugin
					plugin: [
						"@kilocode/kilo-indexing",
						"@kilocode/plugin-atomic-chat",
						"file:///app/kilo-plugins/caller-context.js",
					],
					// Resolved {env:...} placeholders for mcp.desktop (NOT drift!)
					mcp: {
						desktop: {
							type: "remote",
							url: "http://127.0.0.1:54321/mcp",
							enabled: true,
						},
					},
					indexing: { kilo: { baseUrl: "https://api.kilo.ai" } },
					// Server still has older model value than edited disk file -> value-differs drift
					model: "anthropic/claude-sonnet-4-5",
					// Markdown command loaded by kilo serve (not in JSON config files)
					command: {
						review: { description: "Review PR" },
					},
				},
				rawRedacted: '{"model":"anthropic/claude-sonnet-4-5"}',
			},
		});

		const model = resolveConfigExplorerModel(snapshot, { agent: "code" });

		// Multi-file L2 metadata propagates onto the layer summary
		expect(model.layers.find((l) => l.id === "user-global")?.files).toEqual([
			"/Users/dev/.config/kilo/kilo.json",
			"/Users/dev/.config/kilo/kilo.jsonc",
		]);

		// Built-in plugins appear alongside Desktop inline plugin, keeping L5 provenance on Desktop's plugin
		const pluginSection = model.configSections.find((s) => s.name === "plugin");
		expect(pluginSection?.entries.map((e) => [e.key, e.winningLayer, e.serverDrift])).toEqual([
			["@kilocode/kilo-indexing", "builtin", "server-only"],
			["@kilocode/plugin-atomic-chat", "builtin", "server-only"],
			["file:///app/kilo-plugins/caller-context.js", "inline-content", undefined],
		]);

		// Resolved {env:...} placeholders on mcp.desktop show live resolved values without false drift
		const mcpDesktop = model.configSections
			.find((s) => s.name === "mcp")
			?.entries.find((e) => e.key === "desktop");
		expect(mcpDesktop?.winningLayer).toBe("config-dir");
		expect(mcpDesktop?.owner).toBe("kilo.agent");
		expect(mcpDesktop?.serverDrift).toBeUndefined();
		expect(mcpDesktop?.value).toEqual({
			type: "remote",
			url: "http://127.0.0.1:54321/mcp",
			enabled: true,
		});

		// Model differs between running server and disk -> displays live server value & flags value-differs
		const modelEntry = model.configSections.find((s) => s.name === "model")?.entries[0];
		expect(modelEntry?.value).toBe("anthropic/claude-sonnet-4-5");
		expect(modelEntry?.diskValue).toBe("anthropic/claude-opus-4-6");
		expect(modelEntry?.serverDrift).toBe("value-differs");
		expect(modelEntry?.winningLayer).toBe("user-global");

		// Disk-only key not yet loaded by running server is flagged disk-only
		const pendingEntry = model.configSections.find((s) => s.name === "pending_disk_key")
			?.entries[0];
		expect(pendingEntry?.serverDrift).toBe("disk-only");

		// Server-only non-empty section (`command`) is surfaced; empty `{}` sections are skipped
		expect(model.configSections.find((s) => s.name === "command")?.entries[0]).toMatchObject({
			key: "review",
			winningLayer: "builtin",
			serverDrift: "server-only",
		});
		expect(model.configSections.find((s) => s.name === "agent")).toBeUndefined();
		expect(model.configSections.find((s) => s.name === "instruction_origins")).toBeUndefined();
		expect(model.layers.find((l) => l.id === "builtin")?.configSectionCount).toBeGreaterThan(0);
	});

	it("anchors live agent decomposition on liveConfig.config when disk config drifted, preserving guardrails and preventing L1 leaks", () => {
		const serverTopLevel = [
			{ permission: "old_server_rule", pattern: "*", action: "allow" as const },
			{ permission: "suggest", pattern: "*", action: "deny" as const },
			{ permission: "bash*", pattern: "tar *", action: "ask" as const },
			{ permission: "bash*", pattern: "unzip *", action: "ask" as const },
			{ permission: "bash*", pattern: "gzip *", action: "ask" as const },
			{ permission: "bash*", pattern: "gunzip *", action: "ask" as const },
		];
		const snapshot = makeSnapshot({
			userGlobal: {
				path: "/Users/dev/.config/kilo/kilo.jsonc",
				exists: true,
				config: {
					// Disk was edited after server started (different top-level & agent.plan rules)
					permission: { new_disk_rule: "allow" },
					agent: {
						plan: { permission: { edit: "allow" } },
					},
				},
				rawRedacted: "{}",
			},
			liveConfig: {
				status: "loaded",
				config: {
					permission: {
						old_server_rule: "allow",
						suggest: "deny",
						"bash*": {
							"tar *": "ask",
							"unzip *": "ask",
							"gzip *": "ask",
							"gunzip *": "ask",
						},
					},
					agent: {
						plan: { permission: { webfetch: "allow" } },
					},
				},
				rawRedacted: "{}",
			},
			agents: {
				status: "loaded",
				agents: [
					{
						name: "plan",
						mode: "primary",
						native: true,
						permission: [
							// L1
							{ permission: "*", pattern: "*", action: "allow" },
							// Running server's top-level permission (matches liveConfig, NOT disk)
							...serverTopLevel,
							// L6 built-in override
							{ permission: "*", pattern: "*", action: "deny" },
							// Running server's agent.plan.permission (matches liveConfig, NOT disk)
							{ permission: "webfetch", pattern: "*", action: "allow" },
							// L6 non-overridable guardrail
							{ permission: "edit", pattern: "*", action: "deny" },
							{ permission: "edit", pattern: ".kilo/plans/*.md", action: "allow" },
						],
					},
				],
			},
		});

		const model = resolveConfigExplorerModel(snapshot, { agent: "plan" });

		// Stale server rule must NOT leak into L1 built-in defaults
		const l1Rules = model.allPermissionRules.filter((r) => r.layer === "builtin");
		expect(l1Rules.some((r) => r.permission === "old_server_rule")).toBe(false);
		expect(l1Rules).toHaveLength(1);

		// Plan's non-overridable edit guardrail must STILL beat disk agent.plan.permission.edit: allow
		const editSrc = evaluatePermissionTrace(model, { permission: "edit", pattern: "src/app.ts" });
		expect(editSrc.winner?.action).toBe("deny");
		expect(editSrc.winner?.layer).toBe("agent");
		expect(editSrc.winner?.note).toMatch(/guardrail/i);
	});

	it("reconciles tuple plugin entries by specifier with drift checks and preserves full disk value on map/scalar shape mismatch", () => {
		const snapshot = makeSnapshot({
			userGlobal: {
				path: "/Users/dev/.config/kilo/kilo.jsonc",
				exists: true,
				config: {
					plugin: [["@acme/plugin", { mode: "strict" }]],
					lsp: {
						ts: { command: ["tsls"] },
						py: { command: ["pyls"] },
					},
				},
				rawRedacted: "{}",
			},
			liveConfig: {
				status: "loaded",
				config: {
					mcp: {
						desktop: {
							type: "remote",
							url: "http://127.0.0.1:54321/mcp",
							enabled: true,
						},
					},
					indexing: { kilo: { baseUrl: "https://api.kilo.ai" } },
					plugin: [
						["@builtin/tuple", { v: 1 }],
						["@acme/plugin", { mode: "relaxed" }],
						"file:///app/kilo-plugins/caller-context.js",
					],
					lsp: false,
				},
				rawRedacted: "{}",
			},
		});

		const model = resolveConfigExplorerModel(snapshot, { agent: "code" });

		// Tuple plugin entries are keyed by specifier (no [0] collision) and flag option drift
		const pluginSection = model.configSections.find((s) => s.name === "plugin");
		const builtinTuple = pluginSection?.entries.find((e) => e.key === "@builtin/tuple");
		expect(builtinTuple).toMatchObject({
			value: ["@builtin/tuple", { v: 1 }],
			winningLayer: "builtin",
			serverDrift: "server-only",
		});
		const acmeTuple = pluginSection?.entries.find((e) => e.key === "@acme/plugin");
		expect(acmeTuple).toMatchObject({
			value: ["@acme/plugin", { mode: "relaxed" }],
			diskValue: ["@acme/plugin", { mode: "strict" }],
			winningLayer: "user-global",
			serverDrift: "value-differs",
		});

		// Map-vs-scalar shape mismatch emits a single section-keyed entry with the full disk map
		const lspSection = model.configSections.find((s) => s.name === "lsp");
		expect(lspSection?.entries).toEqual([
			expect.objectContaining({
				key: "lsp",
				value: false,
				diskValue: {
					ts: { command: ["tsls"] },
					py: { command: ["pyls"] },
				},
				winningLayer: "user-global",
				serverDrift: "value-differs",
			}),
		]);
	});
});
