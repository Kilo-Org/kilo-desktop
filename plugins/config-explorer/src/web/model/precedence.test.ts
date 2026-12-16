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
});
