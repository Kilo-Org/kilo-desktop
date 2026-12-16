import type {
	ConfigInspectionSnapshot,
	DesktopToolInfo,
	PermissionRule,
} from "@kilo-desktop/plugin-core/contracts";

export type PermissionAction = PermissionRule["action"];

/**
 * The 8 layers of Kilo's configuration and permission precedence stack,
 * ordered lowest (1) → highest (8). Last match wins.
 */
export const LAYER_ORDER = [
	"builtin",
	"user-global",
	"project",
	"config-dir",
	"inline-content",
	"agent",
	"session",
	"runtime-approved",
] as const;

export type LayerId = (typeof LAYER_ORDER)[number];

export type LayerStatus = "active" | "empty" | "absent" | "unselected" | "error" | "runtime-only";

export interface LayerSummary {
	readonly id: LayerId;
	readonly rank: number;
	readonly label: string;
	readonly shortLabel: string;
	readonly description: string;
	readonly status: LayerStatus;
	readonly statusNote?: string;
	readonly path?: string;
	readonly canReveal?: boolean;
	readonly permissionCount: number;
	readonly configSectionCount: number;
	readonly rawRedacted: string | null;
	readonly parseError?: string;
}

export interface SourcedPermissionRule {
	readonly id: string;
	readonly permission: string;
	readonly pattern: string;
	readonly action: PermissionAction;
	readonly layer: LayerId;
	readonly order: number;
	readonly owner?: string;
	readonly toolKey?: string;
	readonly toolTitle?: string;
	readonly note?: string;
}

export interface EffectivePermissionRule extends SourcedPermissionRule {
	/** Lower-precedence rules overridden by this rule (exact or narrower-matched). */
	readonly shadowed: readonly SourcedPermissionRule[];
	/** True when a higher-precedence rule also covers this rule's `(permission, pattern)`. */
	readonly coveredByHigher?: SourcedPermissionRule;
}

export interface ConfigEntryContribution {
	readonly layer: LayerId;
	readonly owner?: string;
	readonly value: unknown;
}

export interface MergedConfigEntry {
	readonly key: string;
	readonly value: unknown;
	readonly winningLayer: LayerId;
	readonly owner?: string;
	readonly contributions: readonly ConfigEntryContribution[];
}

export interface ConfigSectionView {
	readonly name: string;
	readonly kind: "map" | "list" | "scalar";
	readonly entries: readonly MergedConfigEntry[];
}

export interface PermissionTraceMatch extends SourcedPermissionRule {
	readonly isWinner: boolean;
}

export interface PermissionTrace {
	readonly permission: string;
	readonly pattern: string;
	readonly matches: readonly PermissionTraceMatch[];
	readonly winner: SourcedPermissionRule | null;
	readonly runtimeCaveat: string;
}

export interface ConfigExplorerModel {
	readonly agent: string;
	readonly availableAgents: readonly string[];
	readonly layers: readonly LayerSummary[];
	readonly allPermissionRules: readonly SourcedPermissionRule[];
	readonly effectivePermissions: readonly EffectivePermissionRule[];
	readonly configSections: readonly ConfigSectionView[];
	readonly desktopTools: readonly DesktopToolInfo[];
}

const DEFAULT_AGENTS = ["code", "architect", "ask", "debug", "orchestrator"] as const;

const KNOWN_SECTION_ORDER = [
	"mcp",
	"provider",
	"agent",
	"command",
	"plugin",
	"indexing",
	"model",
	"small_model",
	"instructions",
] as const;

const RUNTIME_CAVEAT =
	'Clicking "Always allow" during a chat adds a Layer 8 in-memory rule to the running workspace instance in kilo serve. Runtime approved rules override Layers 1–7, are not queryable via Kilo\'s HTTP API, and reset when kilo serve restarts.';

/**
 * Representative built-in Kilo CLI default permission rules for primary agents
 * (Layer 1, lowest precedence). Notably `*` defaults to `allow` (which covers
 * MCP tools unless overridden by higher layers), while `bash` defaults to
 * `ask` with safe read/archive commands allowed (which Desktop's
 * `KILO_CONFIG_CONTENT` narrows back to `ask` for archive extractors).
 */
const BUILTIN_DEFAULT_RULES: readonly (PermissionRule & { readonly note?: string })[] = [
	{
		permission: "*",
		pattern: "*",
		action: "allow",
		note: "Default catch-all (includes MCP tools)",
	},
	{ permission: "doom_loop", pattern: "*", action: "ask" },
	{ permission: "external_directory", pattern: "*", action: "ask" },
	{ permission: "read", pattern: "*", action: "allow" },
	{ permission: "read", pattern: "*.env", action: "ask" },
	{ permission: "read", pattern: "*.env.*", action: "ask" },
	{ permission: "read", pattern: "*.env.example", action: "allow" },
	{ permission: "bash", pattern: "*", action: "ask" },
	{ permission: "bash", pattern: "cat *", action: "allow" },
	{ permission: "bash", pattern: "ls *", action: "allow" },
	{ permission: "bash", pattern: "rg *", action: "allow" },
	{ permission: "bash", pattern: "grep *", action: "allow" },
	{ permission: "bash", pattern: "tar *", action: "allow" },
	{ permission: "bash", pattern: "unzip *", action: "allow" },
	{ permission: "bash", pattern: "gzip *", action: "allow" },
	{ permission: "bash", pattern: "gunzip *", action: "allow" },
	{ permission: "suggest", pattern: "*", action: "allow" },
	{ permission: "question", pattern: "*", action: "allow" },
	{ permission: "plan_enter", pattern: "*", action: "allow" },
	{ permission: "semantic_search", pattern: "*", action: "allow" },
];

const BUILTIN_RAW_CONFIG = {
	permission: {
		"*": "allow",
		doom_loop: "ask",
		external_directory: "ask",
		read: {
			"*": "allow",
			"*.env": "ask",
			"*.env.*": "ask",
			"*.env.example": "allow",
		},
		bash: {
			"*": "ask",
			"cat *": "allow",
			"ls *": "allow",
			"rg *": "allow",
			"grep *": "allow",
			"tar *": "allow",
			"unzip *": "allow",
			"gzip *": "allow",
			"gunzip *": "allow",
		},
		suggest: "allow",
		question: "allow",
		plan_enter: "allow",
		semantic_search: "allow",
	},
};

function escapeRegExp(value: string): string {
	return value.replace(/[.+^${}()|[\]\\]/g, "\\$&");
}

/**
 * Mirrors Kilo CLI's `Wildcard.match` semantics:
 * - `*` matches zero or more of any character (including newlines)
 * - `?` matches any single character
 * - A trailing ` *` makes the space and arguments optional so `"tar *"` also matches bare `"tar"`.
 */
export function matchesWildcard(value: string, pattern: string): boolean {
	if (pattern === "*") return true;
	const hasTrailingSpaceWildcard = pattern.endsWith(" *");
	const core = hasTrailingSpaceWildcard ? pattern.slice(0, -2) : pattern;
	const escaped = escapeRegExp(core).replace(/\*/g, ".*").replace(/\?/g, ".");
	const source = hasTrailingSpaceWildcard ? `^${escaped}(?:\\s.*)?$` : `^${escaped}$`;
	return new RegExp(source, "s").test(value);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isPermissionAction(value: unknown): value is PermissionAction {
	return value === "allow" || value === "ask" || value === "deny";
}

function extractPermissionRules(permissionConfig: unknown): Array<{
	readonly permission: string;
	readonly pattern: string;
	readonly action: PermissionAction;
}> {
	if (isPermissionAction(permissionConfig)) {
		return [{ permission: "*", pattern: "*", action: permissionConfig }];
	}
	if (!isPlainRecord(permissionConfig)) return [];
	const rules: Array<{
		readonly permission: string;
		readonly pattern: string;
		readonly action: PermissionAction;
	}> = [];
	for (const [permission, entry] of Object.entries(permissionConfig)) {
		if (isPermissionAction(entry)) {
			rules.push({ permission, pattern: "*", action: entry });
		} else if (isPlainRecord(entry)) {
			for (const [pattern, action] of Object.entries(entry)) {
				if (isPermissionAction(action)) {
					rules.push({ permission, pattern, action });
				}
			}
		}
	}
	return rules;
}

function deepMergeObjects(
	base: Record<string, unknown>,
	override: Record<string, unknown>,
): Record<string, unknown> {
	const result: Record<string, unknown> = { ...base };
	for (const [key, value] of Object.entries(override)) {
		const existing = result[key];
		if (isPlainRecord(existing) && isPlainRecord(value)) {
			result[key] = deepMergeObjects(existing, value);
		} else {
			result[key] = value;
		}
	}
	return result;
}

function nonPermissionSectionKeys(config: Record<string, unknown> | null): string[] {
	if (!config) return [];
	return Object.keys(config).filter((key) => key !== "permission" && key !== "$schema");
}

function resolveToolOwner(
	permission: string,
	toolsByWireName: ReadonlyMap<string, DesktopToolInfo>,
): { readonly owner?: string; readonly toolKey?: string; readonly toolTitle?: string } {
	const tool = toolsByWireName.get(permission);
	if (!tool) return {};
	return { owner: tool.pluginId, toolKey: tool.key, toolTitle: tool.title };
}

function extractAgentPermissionFromConfig(
	config: Record<string, unknown> | null,
	agent: string,
): unknown {
	if (!config || !isPlainRecord(config.agent)) return undefined;
	const agentEntry = config.agent[agent];
	if (!isPlainRecord(agentEntry)) return undefined;
	return agentEntry.permission;
}

function discoverAvailableAgents(configs: readonly (Record<string, unknown> | null)[]): string[] {
	const seen = new Set<string>(DEFAULT_AGENTS);
	for (const config of configs) {
		if (!config || !isPlainRecord(config.agent)) continue;
		for (const name of Object.keys(config.agent)) {
			seen.add(name);
		}
	}
	return [...seen];
}

function buildEffectivePermissions(
	allRules: readonly SourcedPermissionRule[],
): EffectivePermissionRule[] {
	const byExactKey = new Map<string, SourcedPermissionRule[]>();
	for (const rule of allRules) {
		const key = `${rule.permission}\0${rule.pattern}`;
		const list = byExactKey.get(key) ?? [];
		list.push(rule);
		byExactKey.set(key, list);
	}

	const exactWinners: SourcedPermissionRule[] = [];
	const exactShadowedMap = new Map<string, SourcedPermissionRule[]>();
	for (const [key, group] of byExactKey) {
		const winner = group.at(-1)!;
		exactWinners.push(winner);
		exactShadowedMap.set(key, group.slice(0, -1));
	}

	exactWinners.sort((a, b) => a.order - b.order);

	return exactWinners.map((rule) => {
		const key = `${rule.permission}\0${rule.pattern}`;
		const shadowed = [...(exactShadowedMap.get(key) ?? [])];

		// Also include earlier rules with the same pattern whose permission is matched
		// by a wildcard permission like `bash*` overriding `bash` for `tar *`.
		if (rule.permission.includes("*") || rule.permission.includes("?")) {
			for (const earlier of exactWinners) {
				if (earlier.order >= rule.order) continue;
				if (earlier.permission === rule.permission) continue;
				if (
					earlier.pattern === rule.pattern &&
					matchesWildcard(earlier.permission, rule.permission)
				) {
					shadowed.push(earlier);
				}
			}
		}

		// Find any higher-precedence rule that supersedes this rule for all inputs it targets.
		let coveredByHigher: SourcedPermissionRule | undefined;
		for (const later of exactWinners) {
			if (later.order <= rule.order) continue;
			const samePermission = later.permission === rule.permission;
			const laterMatchesPerm = matchesWildcard(rule.permission, later.permission);
			const laterMatchesPattern =
				later.pattern === rule.pattern ||
				(later.pattern === "*" && rule.pattern !== "*") ||
				matchesWildcard(rule.pattern, later.pattern);
			if (laterMatchesPerm && laterMatchesPattern && (!samePermission || later.pattern === "*")) {
				coveredByHigher = later;
			}
		}

		shadowed.sort((a, b) => a.order - b.order);
		return {
			...rule,
			shadowed,
			...(coveredByHigher ? { coveredByHigher } : {}),
		};
	});
}

interface ConfigLayerInput {
	readonly layer: LayerId;
	readonly config: Record<string, unknown> | null;
	readonly ownerFor?: (section: string, key: string) => string | undefined;
}

function buildConfigSections(layerInputs: readonly ConfigLayerInput[]): ConfigSectionView[] {
	const sectionNames = new Set<string>();
	for (const input of layerInputs) {
		for (const key of nonPermissionSectionKeys(input.config)) {
			sectionNames.add(key);
		}
	}

	const orderedNames = [...sectionNames].sort((a, b) => {
		const ia = KNOWN_SECTION_ORDER.indexOf(a as (typeof KNOWN_SECTION_ORDER)[number]);
		const ib = KNOWN_SECTION_ORDER.indexOf(b as (typeof KNOWN_SECTION_ORDER)[number]);
		if (ia !== -1 && ib !== -1) return ia - ib;
		if (ia !== -1) return -1;
		if (ib !== -1) return 1;
		return a.localeCompare(b);
	});

	return orderedNames.map((sectionName) => {
		const rawContributions: Array<{
			readonly layer: LayerId;
			readonly value: unknown;
			readonly ownerFor?: ((section: string, key: string) => string | undefined) | undefined;
		}> = [];
		for (const input of layerInputs) {
			if (!input.config || !(sectionName in input.config)) continue;
			rawContributions.push({
				layer: input.layer,
				value: input.config[sectionName],
				ownerFor: input.ownerFor,
			});
		}

		const lastValue = rawContributions.at(-1)?.value;
		if (isPlainRecord(lastValue)) {
			const entryKeys = new Set<string>();
			for (const item of rawContributions) {
				if (isPlainRecord(item.value)) {
					for (const key of Object.keys(item.value)) entryKeys.add(key);
				}
			}

			const entries: MergedConfigEntry[] = [...entryKeys]
				.sort((a, b) => a.localeCompare(b))
				.map((key) => {
					const contributions: ConfigEntryContribution[] = [];
					let mergedValue: unknown;
					let winningLayer: LayerId = rawContributions[0]!.layer;
					let winningOwner: string | undefined;

					for (const item of rawContributions) {
						if (!isPlainRecord(item.value) || !(key in item.value)) continue;
						const nextVal = item.value[key];
						const owner = item.ownerFor?.(sectionName, key);
						contributions.push({
							layer: item.layer,
							...(owner ? { owner } : {}),
							value: nextVal,
						});
						if (isPlainRecord(mergedValue) && isPlainRecord(nextVal)) {
							mergedValue = deepMergeObjects(mergedValue, nextVal);
						} else {
							mergedValue = nextVal;
						}
						winningLayer = item.layer;
						if (owner) winningOwner = owner;
					}

					return {
						key,
						value: mergedValue,
						winningLayer,
						...(winningOwner ? { owner: winningOwner } : {}),
						contributions,
					};
				});

			return { name: sectionName, kind: "map" as const, entries };
		}

		if (Array.isArray(lastValue)) {
			const entries: MergedConfigEntry[] = [];
			let index = 0;
			for (const item of rawContributions) {
				if (!Array.isArray(item.value)) continue;
				for (const element of item.value) {
					const key = typeof element === "string" ? element : `[${index}]`;
					const owner = item.ownerFor?.(sectionName, key);
					entries.push({
						key,
						value: element,
						winningLayer: item.layer,
						...(owner ? { owner } : {}),
						contributions: [{ layer: item.layer, ...(owner ? { owner } : {}), value: element }],
					});
					index += 1;
				}
			}
			return { name: sectionName, kind: "list" as const, entries };
		}

		const contributions: ConfigEntryContribution[] = rawContributions.map((item) => {
			const owner = item.ownerFor?.(sectionName, sectionName);
			return {
				layer: item.layer,
				...(owner ? { owner } : {}),
				value: item.value,
			};
		});
		const winner = contributions.at(-1)!;
		return {
			name: sectionName,
			kind: "scalar" as const,
			entries: [
				{
					key: sectionName,
					value: winner.value,
					winningLayer: winner.layer,
					...(winner.owner ? { owner: winner.owner } : {}),
					contributions,
				},
			],
		};
	});
}

/**
 * Resolves a redacted `ConfigInspectionSnapshot` into the 8-layer precedence
 * waterfall, provenance-attributed effective permissions (with shadowed rules),
 * and provenance-attributed merged config sections for the selected agent.
 */
export function resolveConfigExplorerModel(
	snapshot: ConfigInspectionSnapshot,
	options: { readonly agent: string },
): ConfigExplorerModel {
	const agent = options.agent.trim() || "code";
	const toolsByWireName = new Map(snapshot.desktopTools.map((tool) => [tool.wireName, tool]));
	const allRules: SourcedPermissionRule[] = [];
	let order = 0;

	const pushRule = (
		layer: LayerId,
		rule: {
			readonly permission: string;
			readonly pattern: string;
			readonly action: PermissionAction;
			readonly owner?: string;
			readonly toolKey?: string;
			readonly toolTitle?: string;
			readonly note?: string;
		},
	) => {
		const id = `${layer}:${order}:${rule.permission}:${rule.pattern}`;
		allRules.push({
			id,
			permission: rule.permission,
			pattern: rule.pattern,
			action: rule.action,
			layer,
			order: order++,
			...(rule.owner ? { owner: rule.owner } : {}),
			...(rule.toolKey ? { toolKey: rule.toolKey } : {}),
			...(rule.toolTitle ? { toolTitle: rule.toolTitle } : {}),
			...(rule.note ? { note: rule.note } : {}),
		});
	};

	// Layer 1: Built-in Kilo defaults
	for (const rule of BUILTIN_DEFAULT_RULES) {
		pushRule("builtin", rule);
	}
	const builtinPermCount = BUILTIN_DEFAULT_RULES.length;

	// Layer 2: User global config
	const userGlobalRules = extractPermissionRules(snapshot.userGlobal.config?.permission);
	for (const rule of userGlobalRules) {
		pushRule("user-global", {
			...rule,
			...resolveToolOwner(rule.permission, toolsByWireName),
		});
	}

	// Layer 3: Project config
	const projectRules = extractPermissionRules(snapshot.project?.config?.permission);
	for (const rule of projectRules) {
		pushRule("project", {
			...rule,
			...resolveToolOwner(rule.permission, toolsByWireName),
		});
	}

	// Layer 4: KILO_CONFIG_DIR (Desktop app-owned kilo.jsonc + ownership sidecar)
	const configDirRules = extractPermissionRules(snapshot.configDir.config?.permission);
	for (const rule of configDirRules) {
		const sidecarOwner = snapshot.configDir.owners[`permission:${rule.permission}`];
		const toolMeta = resolveToolOwner(rule.permission, toolsByWireName);
		pushRule("config-dir", {
			...rule,
			...toolMeta,
			...(sidecarOwner ? { owner: sidecarOwner } : {}),
		});
	}

	// Layer 5: KILO_CONFIG_CONTENT (Desktop live inline env config)
	const inlineRules = extractPermissionRules(snapshot.inlineContent.config.permission);
	for (const rule of inlineRules) {
		const toolMeta = resolveToolOwner(rule.permission, toolsByWireName);
		pushRule("inline-content", {
			...rule,
			owner: toolMeta.owner ?? "kilo.core",
			...(toolMeta.toolKey ? { toolKey: toolMeta.toolKey } : {}),
			...(toolMeta.toolTitle ? { toolTitle: toolMeta.toolTitle } : {}),
		});
	}

	// Layer 6: Per-agent config (agent.<name>.permission merged across layers 2–5)
	const agentPermissionSources: Array<{
		readonly sourceLayer: LayerId;
		readonly raw: unknown;
		readonly owner?: string | undefined;
	}> = [
		{
			sourceLayer: "user-global",
			raw: extractAgentPermissionFromConfig(snapshot.userGlobal.config, agent),
		},
		{
			sourceLayer: "project",
			raw: extractAgentPermissionFromConfig(snapshot.project?.config ?? null, agent),
		},
		{
			sourceLayer: "config-dir",
			raw: extractAgentPermissionFromConfig(snapshot.configDir.config, agent),
			owner: snapshot.configDir.owners[`agent:${agent}`],
		},
		{
			sourceLayer: "inline-content",
			raw: extractAgentPermissionFromConfig(snapshot.inlineContent.config, agent),
			owner: "kilo.core",
		},
	];
	const agentRawPermissionObjects: Record<string, unknown> = {};
	let agentPermCount = 0;
	for (const entry of agentPermissionSources) {
		if (entry.raw === undefined) continue;
		const extracted = extractPermissionRules(entry.raw);
		for (const rule of extracted) {
			const toolMeta = resolveToolOwner(rule.permission, toolsByWireName);
			pushRule("agent", {
				...rule,
				...toolMeta,
				...(entry.owner && !toolMeta.owner ? { owner: entry.owner } : {}),
				note: `agent.${agent}.permission (from ${entry.sourceLayer})`,
			});
			agentPermCount += 1;
		}
		agentRawPermissionObjects[entry.sourceLayer] = entry.raw;
	}

	// Layer 7: Per-session session.permission
	const sessionRules = snapshot.sessionPermission?.rules ?? [];
	for (const rule of sessionRules) {
		const toolMeta = resolveToolOwner(rule.permission, toolsByWireName);
		const owner =
			toolMeta.owner ?? (rule.permission === "external_directory" ? "kilo.core" : undefined);
		pushRule("session", {
			...rule,
			...(owner ? { owner } : {}),
			...(toolMeta.toolKey ? { toolKey: toolMeta.toolKey } : {}),
			...(toolMeta.toolTitle ? { toolTitle: toolMeta.toolTitle } : {}),
		});
	}

	const userGlobalSections = nonPermissionSectionKeys(snapshot.userGlobal.config);
	const projectSections = nonPermissionSectionKeys(snapshot.project?.config ?? null);
	const configDirSections = nonPermissionSectionKeys(snapshot.configDir.config);
	const inlineSections = nonPermissionSectionKeys(snapshot.inlineContent.config);

	const fileLayerStatus = (
		layer: ConfigInspectionSnapshot["userGlobal"],
		permCount: number,
		sectionCount: number,
	): LayerStatus => {
		if (layer.parseError) return "error";
		if (!layer.exists) return "absent";
		return permCount + sectionCount > 0 ? "active" : "empty";
	};

	const sessionStatus = (): { readonly status: LayerStatus; readonly note?: string } => {
		const sp = snapshot.sessionPermission;
		if (!sp) return { status: "unselected", note: "Select a chat to inspect session.permission" };
		if (sp.status === "server-stopped") {
			return { status: "empty", note: "Kilo server is stopped" };
		}
		if (sp.status === "unavailable") {
			return { status: "error", note: sp.error ?? "Unavailable" };
		}
		return sp.rules.length > 0
			? { status: "active", note: sp.title }
			: { status: "empty", note: `${sp.title} (no session rules)` };
	};

	const sessionMeta = sessionStatus();

	const layers: LayerSummary[] = [
		{
			id: "builtin",
			rank: 1,
			label: "Built-in Kilo defaults",
			shortLabel: "Built-in",
			description: 'Lowest precedence — default agent rules (MCP tools default to "allow").',
			status: "active",
			permissionCount: builtinPermCount,
			configSectionCount: 0,
			rawRedacted: JSON.stringify(BUILTIN_RAW_CONFIG, undefined, 2),
		},
		{
			id: "user-global",
			rank: 2,
			label: "User global config",
			shortLabel: "User global",
			description: 'Shared with Kilo CLI & VS Code — where Kilo persists "Always allow" rules.',
			status: fileLayerStatus(
				snapshot.userGlobal,
				userGlobalRules.length,
				userGlobalSections.length,
			),
			path: snapshot.userGlobal.path,
			canReveal: snapshot.userGlobal.exists,
			permissionCount: userGlobalRules.length,
			configSectionCount: userGlobalSections.length,
			rawRedacted: snapshot.userGlobal.rawRedacted,
			...(snapshot.userGlobal.parseError ? { parseError: snapshot.userGlobal.parseError } : {}),
		},
		{
			id: "project",
			rank: 3,
			label: "Project config",
			shortLabel: "Project",
			description: "Workspace-level .kilo/kilo.json(c) or opencode.json(c).",
			status: snapshot.project
				? fileLayerStatus(snapshot.project, projectRules.length, projectSections.length)
				: "unselected",
			...(snapshot.project
				? {
						path: snapshot.project.path,
						canReveal: snapshot.project.exists,
						...(snapshot.project.parseError ? { parseError: snapshot.project.parseError } : {}),
					}
				: { statusNote: "Select a workspace folder to inspect project config" }),
			permissionCount: projectRules.length,
			configSectionCount: projectSections.length,
			rawRedacted: snapshot.project?.rawRedacted ?? null,
		},
		{
			id: "config-dir",
			rank: 4,
			label: "KILO_CONFIG_DIR",
			shortLabel: "Config Dir",
			description:
				"Desktop's app-owned kilo.jsonc, annotated with plugin ownership from .kilo-desktop-ownership.json.",
			status: fileLayerStatus(snapshot.configDir, configDirRules.length, configDirSections.length),
			path: snapshot.configDir.path,
			canReveal: snapshot.configDir.exists,
			permissionCount: configDirRules.length,
			configSectionCount: configDirSections.length,
			rawRedacted: snapshot.configDir.rawRedacted,
			...(snapshot.configDir.parseError ? { parseError: snapshot.configDir.parseError } : {}),
		},
		{
			id: "inline-content",
			rank: 5,
			label: "KILO_CONFIG_CONTENT",
			shortLabel: "Environment Variables",
			description:
				snapshot.inlineContent.source === "live"
					? "Desktop's live inline env config passed to the running kilo serve spawn."
					: "Preview of Desktop's inline env config (kilo serve is currently stopped).",
			status: inlineRules.length + inlineSections.length > 0 ? "active" : "empty",
			statusNote:
				snapshot.inlineContent.source === "live" ? "Live from running server" : "Preview (stopped)",
			permissionCount: inlineRules.length,
			configSectionCount: inlineSections.length,
			rawRedacted: snapshot.inlineContent.rawRedacted,
		},
		{
			id: "agent",
			rank: 6,
			label: `Per-agent (${agent})`,
			shortLabel: `Agent: ${agent}`,
			description: `Rules from agent.${agent}.permission override top-level permission blocks.`,
			status: agentPermCount > 0 ? "active" : "empty",
			statusNote:
				agentPermCount > 0
					? `${agentPermCount} override${agentPermCount === 1 ? "" : "s"} for ${agent}`
					: `No agent.${agent}.permission overrides`,
			permissionCount: agentPermCount,
			configSectionCount: 0,
			rawRedacted:
				agentPermCount > 0 ? JSON.stringify(agentRawPermissionObjects, undefined, 2) : null,
		},
		{
			id: "session",
			rank: 7,
			label: "Per-session (session.permission)",
			shortLabel: "Session",
			description: "Saved chatPermissionRules attached to the selected chat in Kilo.",
			status: sessionMeta.status,
			...(sessionMeta.note ? { statusNote: sessionMeta.note } : {}),
			permissionCount: sessionRules.length,
			configSectionCount: 0,
			rawRedacted:
				snapshot.sessionPermission?.status === "loaded"
					? JSON.stringify(snapshot.sessionPermission.rules, undefined, 2)
					: null,
			...(snapshot.sessionPermission?.error
				? { parseError: snapshot.sessionPermission.error }
				: {}),
		},
		{
			id: "runtime-approved",
			rank: 8,
			label: "Runtime in-memory approved",
			shortLabel: "Runtime",
			description:
				'Highest precedence — "Always allow" clicks in the active workspace instance (not queryable via API; lost on kilo serve restart).',
			status: "runtime-only",
			statusNote: "Runtime-only · not queryable via API",
			permissionCount: 0,
			configSectionCount: 0,
			rawRedacted: null,
		},
	];

	const configSections = buildConfigSections([
		{ layer: "user-global", config: snapshot.userGlobal.config },
		{ layer: "project", config: snapshot.project?.config ?? null },
		{
			layer: "config-dir",
			config: snapshot.configDir.config,
			ownerFor: (section, key) => snapshot.configDir.owners[`${section}:${key}`],
		},
		{
			layer: "inline-content",
			config: snapshot.inlineContent.config,
			ownerFor: () => "kilo.core",
		},
	]);

	const availableAgents = discoverAvailableAgents([
		snapshot.userGlobal.config,
		snapshot.project?.config ?? null,
		snapshot.configDir.config,
		snapshot.inlineContent.config,
	]);

	return {
		agent,
		availableAgents,
		layers,
		allPermissionRules: allRules,
		effectivePermissions: buildEffectivePermissions(allRules),
		configSections,
		desktopTools: snapshot.desktopTools,
	};
}

/**
 * Evaluates a `(permission, pattern)` query against every rule in Layers 1→7
 * in Kilo's exact precedence order (last matching rule wins).
 */
export function evaluatePermissionTrace(
	model: ConfigExplorerModel,
	query: { readonly permission: string; readonly pattern: string },
): PermissionTrace {
	const permission = query.permission.trim();
	const pattern = query.pattern.trim() || "*";
	const rawMatches = model.allPermissionRules.filter(
		(rule) =>
			matchesWildcard(permission, rule.permission) && matchesWildcard(pattern, rule.pattern),
	);
	const winnerIndex = rawMatches.length - 1;
	const matches: PermissionTraceMatch[] = rawMatches.map((rule, index) => ({
		...rule,
		isWinner: index === winnerIndex,
	}));
	return {
		permission,
		pattern,
		matches,
		winner: winnerIndex >= 0 ? rawMatches[winnerIndex]! : null,
		runtimeCaveat: RUNTIME_CAVEAT,
	};
}

/** Filters effective permission rules to those authored or shadowed by a specific layer. */
export function filterPermissionsByLayer(
	rules: readonly EffectivePermissionRule[],
	selectedLayer: LayerId | null,
): readonly EffectivePermissionRule[] {
	if (!selectedLayer) return rules;
	return rules.filter(
		(rule) =>
			rule.layer === selectedLayer ||
			rule.shadowed.some((shadow) => shadow.layer === selectedLayer),
	);
}

/** Filters merged config sections to entries contributed by a specific layer. */
export function filterConfigSectionsByLayer(
	sections: readonly ConfigSectionView[],
	selectedLayer: LayerId | null,
): readonly ConfigSectionView[] {
	if (!selectedLayer) return sections;
	return sections
		.map((section) => ({
			...section,
			entries: section.entries.filter((entry) =>
				entry.contributions.some((contribution) => contribution.layer === selectedLayer),
			),
		}))
		.filter((section) => section.entries.length > 0);
}
