import type {
	ConfigInspectionSnapshot,
	DesktopToolInfo,
	InspectedAgent,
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

export interface LayerMetadata {
	readonly id: LayerId;
	readonly rank: number;
	readonly label: string;
	readonly shortLabel: string;
}

const LAYER_LABELS: Record<LayerId, { readonly label: string; readonly shortLabel: string }> = {
	builtin: { label: "Built-in Kilo defaults", shortLabel: "Built-in" },
	"user-global": { label: "User global config", shortLabel: "User global" },
	project: { label: "Project config", shortLabel: "Project" },
	"config-dir": { label: "KILO_CONFIG_DIR", shortLabel: "KILO_CONFIG_DIR" },
	"inline-content": { label: "KILO_CONFIG_CONTENT", shortLabel: "KILO_CONFIG_CONTENT" },
	agent: { label: "Per-agent", shortLabel: "Agent" },
	session: { label: "Per-session (session.permission)", shortLabel: "session.permission" },
	"runtime-approved": { label: "Runtime in-memory approved", shortLabel: "Runtime" },
};

/** Single canonical source of layer ranks and labels derived from `LAYER_ORDER`. */
export const LAYER_META: Record<LayerId, LayerMetadata> = Object.fromEntries(
	LAYER_ORDER.map((id, index) => [
		id,
		{
			id,
			rank: index + 1,
			label: LAYER_LABELS[id].label,
			shortLabel: LAYER_LABELS[id].shortLabel,
		},
	]),
) as Record<LayerId, LayerMetadata>;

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
	readonly files?: readonly string[];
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
	/** Lower-precedence rules overridden by this winning rule (exact, deep-merged, or wildcard-covered). */
	readonly shadowed: readonly SourcedPermissionRule[];
}

export interface ConfigEntryContribution {
	readonly layer: LayerId;
	readonly owner?: string;
	readonly value: unknown;
}

export type ConfigServerDrift = "server-only" | "value-differs" | "disk-only";

export interface MergedConfigEntry {
	readonly key: string;
	readonly value: unknown;
	readonly winningLayer: LayerId;
	readonly owner?: string;
	readonly contributions: readonly ConfigEntryContribution[];
	/** Set when live `GET /config` differs from what disk L2–L5 layers predict. */
	readonly serverDrift?: ConfigServerDrift;
	/** Disk-predicted value when `serverDrift === "value-differs"`. */
	readonly diskValue?: unknown;
	/** Provenance note for entries sourced directly from `kilo serve`. */
	readonly note?: string;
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
	readonly liveConfig: ConfigInspectionSnapshot["liveConfig"];
	readonly desktopTools: readonly DesktopToolInfo[];
}

const DEFAULT_AGENTS = ["code", "plan", "ask", "debug", "orchestrator"] as const;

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

/** Top-level array keys that Kilo CLI concatenates & deduplicates across layers. */
const CONCAT_LIST_SECTIONS = new Set(["plugin", "instructions"]);

const RUNTIME_CAVEAT =
	'Clicking "Always allow" during a chat adds a Layer 8 in-memory rule to the running workspace instance in kilo serve. Runtime approved rules override Layers 1–7, are not queryable via Kilo\'s HTTP API, and reset when kilo serve restarts.';

/**
 * Representative built-in Kilo CLI default permission rules for primary agents
 * (Layer 1, lowest precedence). Single source of truth for both the Raw tab
 * and the Layer 1 ruleset.
 */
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
} as const;

const BUILTIN_RULE_NOTES: Readonly<Record<string, string>> = {
	"*\0*": "Default catch-all (includes MCP tools)",
};

/**
 * Linear-time $O(|str| + |pat|)$ two-pointer glob matcher supporting `*`
 * (zero or more of any character, including newlines) and `?` (any single char).
 */
function matchGlobLinear(str: string, pat: string): boolean {
	let s = 0;
	let p = 0;
	let starIdx = -1;
	let matchIdx = 0;

	while (s < str.length) {
		if (p < pat.length && pat[p] !== "*" && (pat[p] === "?" || pat[p] === str[s])) {
			s += 1;
			p += 1;
		} else if (p < pat.length && pat[p] === "*") {
			starIdx = p;
			matchIdx = s;
			p += 1;
		} else if (starIdx !== -1) {
			p = starIdx + 1;
			matchIdx += 1;
			s = matchIdx;
		} else {
			return false;
		}
	}

	while (p < pat.length && pat[p] === "*") {
		p += 1;
	}
	return p === pat.length;
}

/**
 * Mirrors Kilo CLI's `Wildcard.match` semantics in linear time (immune to ReDoS):
 * - `*` matches zero or more of any character (including newlines)
 * - `?` matches any single character
 * - A trailing ` *` makes the whitespace and arguments optional so `"tar *"` also matches bare `"tar"`.
 */
export function matchesWildcard(value: string, pattern: string): boolean {
	if (pattern === "*") return true;
	if (pattern.endsWith(" *")) {
		const core = pattern.slice(0, -2);
		if (matchGlobLinear(value, core)) return true;
		if (matchGlobLinear(value, pattern)) return true;
		// Also match non-space whitespace (tab/newline) after `core`, matching `(?:\s.*)?`.
		if (/[\t\r\n\f\v]/.test(value)) {
			return matchGlobLinear(value.replace(/\s/g, " "), `${core.replace(/\s/g, " ")} *`);
		}
		return false;
	}
	return matchGlobLinear(value, pattern);
}

/**
 * Sound, linear-time glob containment check: returns true only when every
 * concrete string matched by `subset` is guaranteed to be matched by `superset`.
 * - `*` in `superset` matches 0+ tokens of any kind in `subset`
 * - `?` in `superset` matches a literal character or `?` in `subset` (never `*`)
 * - a literal char in `superset` matches only the identical literal char in `subset`
 */
function rawGlobCovers(superset: string, subset: string): boolean {
	let s = 0;
	let p = 0;
	let starIdx = -1;
	let matchIdx = 0;

	while (s < subset.length) {
		const sc = subset[s]!;
		const pc = p < superset.length ? superset[p] : undefined;
		if (pc === "*") {
			starIdx = p;
			matchIdx = s;
			p += 1;
		} else if (pc === "?" && sc !== "*") {
			s += 1;
			p += 1;
		} else if (pc !== undefined && pc !== "?" && sc !== "*" && sc !== "?" && pc === sc) {
			s += 1;
			p += 1;
		} else if (starIdx !== -1) {
			p = starIdx + 1;
			matchIdx += 1;
			s = matchIdx;
		} else {
			return false;
		}
	}

	while (p < superset.length && superset[p] === "*") {
		p += 1;
	}
	return p === superset.length;
}

/**
 * Sound containment for Kilo wildcard patterns (accounting for trailing `" *"`
 * where `"foo *"` matches both bare `"foo"` and `"foo <args>"`).
 */
export function globCovers(superset: string, subset: string): boolean {
	if (superset === "*" || superset === subset) return true;
	// `matchesWildcard` normalizes non-space whitespace (tabs/newlines) to spaces
	// for patterns ending in `" *"`. If `subset` normalizes whitespace while
	// `superset` does not and requires literal whitespace (e.g. `"git commit*"`
	// vs `"git commit *"`), `"git\tcommit foo"` matches `subset` but not `superset`.
	if (subset.endsWith(" *") && !superset.endsWith(" *") && /\s/.test(superset)) {
		return false;
	}

	const supersetBranches = superset.endsWith(" *") ? [superset.slice(0, -2), superset] : [superset];
	const subsetBranches = subset.endsWith(" *") ? [subset.slice(0, -2), subset] : [subset];

	return subsetBranches.every((subBranch) =>
		supersetBranches.some((supBranch) => rawGlobCovers(supBranch, subBranch)),
	);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isPermissionAction(value: unknown): value is PermissionAction {
	return value === "allow" || value === "ask" || value === "deny";
}

interface RawExtractedRule {
	readonly permission: string;
	readonly pattern: string;
	readonly action: PermissionAction;
}

function extractPermissionRules(permissionConfig: unknown): RawExtractedRule[] {
	if (isPermissionAction(permissionConfig)) {
		return [{ permission: "*", pattern: "*", action: permissionConfig }];
	}
	if (!isPlainRecord(permissionConfig)) return [];
	const rules: RawExtractedRule[] = [];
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

const BUILTIN_DEFAULT_RULES: readonly (RawExtractedRule & { readonly note?: string })[] =
	extractPermissionRules(BUILTIN_RAW_CONFIG.permission).map((rule) => {
		const note = BUILTIN_RULE_NOTES[`${rule.permission}\0${rule.pattern}`];
		return note ? { ...rule, note } : rule;
	});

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

function discoverAvailableAgents(
	liveAgents: readonly InspectedAgent[],
	configs: readonly (Record<string, unknown> | null)[],
): string[] {
	const seen = new Set<string>();
	const selectable = liveAgents.filter((entry) => !entry.hidden);
	if (selectable.length > 0) {
		const liveNames = new Set(selectable.map((entry) => entry.name));
		for (const curated of DEFAULT_AGENTS) {
			if (liveNames.has(curated)) seen.add(curated);
		}
		for (const entry of selectable) {
			seen.add(entry.name);
		}
	} else {
		for (const curated of DEFAULT_AGENTS) {
			seen.add(curated);
		}
	}
	for (const config of configs) {
		if (!config || !isPlainRecord(config.agent)) continue;
		for (const name of Object.keys(config.agent)) {
			seen.add(name);
		}
	}
	return [...seen];
}

export function discoverAvailableAgentsFromSnapshot(snapshot: ConfigInspectionSnapshot): string[] {
	return discoverAvailableAgents(
		snapshot.agents.status === "loaded" ? snapshot.agents.agents : [],
		[
			snapshot.userGlobal.config,
			snapshot.project?.config ?? null,
			snapshot.configDir.config,
			snapshot.inlineContent.config,
		],
	);
}

function rulesEqual(
	a: PermissionRule,
	b: Pick<PermissionRule, "permission" | "pattern" | "action">,
): boolean {
	return a.permission === b.permission && a.pattern === b.pattern && a.action === b.action;
}

function findAllSubsequences(
	haystack: readonly PermissionRule[],
	needle: readonly Pick<PermissionRule, "permission" | "pattern" | "action">[],
): number[] {
	if (needle.length === 0 || haystack.length < needle.length) return [];
	const hits: number[] = [];
	for (let i = 0; i <= haystack.length - needle.length; i += 1) {
		let matched = true;
		for (let j = 0; j < needle.length; j += 1) {
			if (!rulesEqual(haystack[i + j]!, needle[j]!)) {
				matched = false;
				break;
			}
		}
		if (matched) hits.push(i);
	}
	return hits;
}

function excludeRanges(
	rules: readonly PermissionRule[],
	ranges: readonly (readonly [number, number])[],
): PermissionRule[] {
	if (ranges.length === 0) return [...rules];
	return rules.filter((_, index) => !ranges.some(([start, end]) => index >= start && index < end));
}

/**
 * Keeps only the last occurrence of each identical `(permission, pattern, action)`
 * triple within a single contiguous slice. Observationally identical under
 * last-match-wins evaluation, while preventing self-shadowing duplicates (e.g.
 * Kilo CLI emitting base defaults twice for `code`).
 */
function dedupeSliceKeepLast(rules: readonly PermissionRule[]): PermissionRule[] {
	const lastIndex = new Map<string, number>();
	for (let i = 0; i < rules.length; i += 1) {
		const rule = rules[i]!;
		lastIndex.set(`${rule.permission}\0${rule.pattern}\0${rule.action}`, i);
	}
	return rules.filter(
		(rule, index) => lastIndex.get(`${rule.permission}\0${rule.pattern}\0${rule.action}`) === index,
	);
}

interface DecomposedLiveAgent {
	readonly hasLiveL1: boolean;
	readonly l1Rules: readonly PermissionRule[];
	readonly preConfig: readonly PermissionRule[];
	readonly guardrails: readonly PermissionRule[];
}

function splitAgentTail(
	tail: readonly PermissionRule[],
	agentConfigLeaves: readonly MergedPermLeaf[],
	liveAgentConfigLeaves: readonly MergedPermLeaf[],
): {
	readonly preConfig: readonly PermissionRule[];
	readonly guardrails: readonly PermissionRule[];
} {
	const anchors = [agentConfigLeaves, liveAgentConfigLeaves].filter((anchor) => anchor.length > 0);
	for (const anchor of anchors) {
		const aHits = findAllSubsequences(tail, anchor);
		if (aHits.length === 0) continue;
		const aLast = aHits.at(-1)!;
		const earlierRanges = aHits
			.slice(0, -1)
			.map((start) => [start, start + anchor.length] as const);
		return {
			preConfig: dedupeSliceKeepLast(excludeRanges(tail.slice(0, aLast), earlierRanges)),
			guardrails: dedupeSliceKeepLast(tail.slice(aLast + anchor.length)),
		};
	}
	return { preConfig: dedupeSliceKeepLast(tail), guardrails: [] };
}

/**
 * Splits a live agent's resolved `permission` array from `GET /agent` around the
 * top-level config rules (L2–L5) and `agent.<name>.permission` (L6 config):
 * - Rules before L2–L5 belong to L1 (overridable by global/project/Desktop config).
 * - Rules after L2–L5 belong to L6 (built-in/definition overrides before
 *   `agent.<name>.permission`, and non-overridable guardrails after it).
 */
function decomposeLiveAgentPermissions(
	liveAgent: InspectedAgent,
	topLevelLeaves: readonly MergedPermLeaf[],
	agentConfigLeaves: readonly MergedPermLeaf[],
	inlineSource: "live" | "preview",
	liveTopLevelLeaves: readonly MergedPermLeaf[] = [],
	liveAgentConfigLeaves: readonly MergedPermLeaf[] = [],
): DecomposedLiveAgent {
	const liveRules = liveAgent.permission;
	const topLevelAnchors = [topLevelLeaves, liveTopLevelLeaves].filter(
		(anchor) => anchor.length > 0,
	);
	for (const anchor of topLevelAnchors) {
		const tHits = findAllSubsequences(liveRules, anchor);
		if (tHits.length > 0) {
			const tLast = tHits.at(-1)!;
			const earlierRanges = tHits
				.slice(0, -1)
				.map((start) => [start, start + anchor.length] as const);
			const l1Rules = dedupeSliceKeepLast(excludeRanges(liveRules.slice(0, tLast), earlierRanges));
			const tail = splitAgentTail(
				liveRules.slice(tLast + anchor.length),
				agentConfigLeaves,
				liveAgentConfigLeaves,
			);
			return { hasLiveL1: true, l1Rules, ...tail };
		}
	}

	if (topLevelLeaves.length > 0) {
		// If liveConfig was unavailable and disk config drifted after `kilo serve` started,
		// anchor on L5 (`KILO_CONFIG_CONTENT`), which matches the running server's spawn env.
		if (inlineSource === "live") {
			const inlineLeaves = topLevelLeaves.filter((leaf) => leaf.layer === "inline-content");
			const iHits = findAllSubsequences(liveRules, inlineLeaves);
			if (iHits.length > 0) {
				const iLast = iHits.at(-1)!;
				const earlierRanges = iHits
					.slice(0, -1)
					.map((start) => [start, start + inlineLeaves.length] as const);
				const prefix = excludeRanges(liveRules.slice(0, iLast), earlierRanges);
				const nonInlineKeys = new Set(
					topLevelLeaves
						.filter((leaf) => leaf.layer !== "inline-content")
						.map((leaf) => `${leaf.permission}\0${leaf.pattern}\0${leaf.action}`),
				);
				let trimEnd = prefix.length;
				while (trimEnd > 0) {
					const candidate = prefix[trimEnd - 1]!;
					if (
						!nonInlineKeys.has(`${candidate.permission}\0${candidate.pattern}\0${candidate.action}`)
					) {
						break;
					}
					trimEnd -= 1;
				}
				const l1Rules = dedupeSliceKeepLast(prefix.slice(0, trimEnd));
				const tail = splitAgentTail(
					liveRules.slice(iLast + inlineLeaves.length),
					agentConfigLeaves,
					liveAgentConfigLeaves,
				);
				return { hasLiveL1: true, l1Rules, ...tail };
			}
		}

		// Agents that ignore top-level config (e.g. compaction/summary/title) override everything at L6.
		return {
			hasLiveL1: false,
			l1Rules: [],
			...splitAgentTail(liveRules, agentConfigLeaves, liveAgentConfigLeaves),
		};
	}

	const agentAnchors = [agentConfigLeaves, liveAgentConfigLeaves].filter(
		(anchor) => anchor.length > 0,
	);
	for (const anchor of agentAnchors) {
		const aHits = findAllSubsequences(liveRules, anchor);
		if (aHits.length > 0) {
			const aLast = aHits.at(-1)!;
			const earlierRanges = aHits
				.slice(0, -1)
				.map((start) => [start, start + anchor.length] as const);
			return {
				hasLiveL1: true,
				l1Rules: dedupeSliceKeepLast(excludeRanges(liveRules.slice(0, aLast), earlierRanges)),
				preConfig: [],
				guardrails: dedupeSliceKeepLast(liveRules.slice(aLast + anchor.length)),
			};
		}
	}

	return {
		hasLiveL1: true,
		l1Rules: dedupeSliceKeepLast(liveRules),
		preConfig: [],
		guardrails: [],
	};
}

interface PermissionMergeSource {
	readonly layer: LayerId;
	readonly raw: unknown;
	readonly ownerFor?: (permission: string) => string | undefined;
	readonly note?: string;
}

interface MergedPermLeaf {
	readonly permission: string;
	readonly pattern: string;
	readonly action: PermissionAction;
	readonly layer: LayerId;
	readonly sourceSeq: number;
	readonly owner?: string;
	readonly toolKey?: string;
	readonly toolTitle?: string;
	readonly note?: string;
	readonly shadowed: SourcedPermissionRule[];
}

type MergedPermEntry =
	| { readonly kind: "scalar"; readonly leaf: MergedPermLeaf }
	| { readonly kind: "map"; readonly leaves: Map<string, MergedPermLeaf> };

function leafToShadowedRule(leaf: MergedPermLeaf): SourcedPermissionRule {
	return {
		id: `merged:${leaf.layer}:${leaf.sourceSeq}:${leaf.permission}:${leaf.pattern}`,
		permission: leaf.permission,
		pattern: leaf.pattern,
		action: leaf.action,
		layer: leaf.layer,
		order: -100_000 + leaf.sourceSeq,
		...(leaf.owner ? { owner: leaf.owner } : {}),
		...(leaf.toolKey ? { toolKey: leaf.toolKey } : {}),
		...(leaf.toolTitle ? { toolTitle: leaf.toolTitle } : {}),
		...(leaf.note ? { note: leaf.note } : {}),
	};
}

/**
 * Deep-merges `permission` objects across Kilo config layers (Layers 2–5, or
 * `agent.<name>.permission` across Layers 2–5) in JS key-insertion order,
 * preserving per-leaf provenance and recording replaced/overwritten lower-layer
 * entries as shadowed rules.
 */
function mergePermissionLayers(
	sources: readonly PermissionMergeSource[],
	toolsByWireName: ReadonlyMap<string, DesktopToolInfo>,
): {
	readonly active: readonly MergedPermLeaf[];
	readonly countsByLayer: ReadonlyMap<LayerId, number>;
} {
	const merged = new Map<string, MergedPermEntry>();
	const countsByLayer = new Map<LayerId, number>();
	let sourceSeq = 0;

	const makeLeaf = (
		source: PermissionMergeSource,
		permission: string,
		pattern: string,
		action: PermissionAction,
		shadowed: SourcedPermissionRule[],
	): MergedPermLeaf => {
		const toolMeta = resolveToolOwner(permission, toolsByWireName);
		const explicitOwner = source.ownerFor?.(permission);
		const owner = explicitOwner ?? toolMeta.owner;
		return {
			permission,
			pattern,
			action,
			layer: source.layer,
			sourceSeq: sourceSeq++,
			...(owner ? { owner } : {}),
			...(toolMeta.toolKey ? { toolKey: toolMeta.toolKey } : {}),
			...(toolMeta.toolTitle ? { toolTitle: toolMeta.toolTitle } : {}),
			...(source.note ? { note: source.note } : {}),
			shadowed,
		};
	};

	const collectEntryRules = (entry: MergedPermEntry): SourcedPermissionRule[] => {
		if (entry.kind === "scalar") {
			return [...entry.leaf.shadowed, leafToShadowedRule(entry.leaf)];
		}
		const rules: SourcedPermissionRule[] = [];
		for (const leaf of entry.leaves.values()) {
			rules.push(...leaf.shadowed, leafToShadowedRule(leaf));
		}
		return rules;
	};

	for (const source of sources) {
		if (source.raw === undefined) continue;
		const normalized: Record<string, unknown> | null = isPermissionAction(source.raw)
			? { "*": source.raw }
			: isPlainRecord(source.raw)
				? source.raw
				: null;
		if (!normalized) continue;

		let layerCount = countsByLayer.get(source.layer) ?? 0;

		for (const [permission, entry] of Object.entries(normalized)) {
			if (isPermissionAction(entry)) {
				layerCount += 1;
				const prev = merged.get(permission);
				const shadowed = prev ? collectEntryRules(prev) : [];
				merged.set(permission, {
					kind: "scalar",
					leaf: makeLeaf(source, permission, "*", entry, shadowed),
				});
			} else if (isPlainRecord(entry)) {
				const validPairs: Array<[string, PermissionAction]> = [];
				for (const [pattern, action] of Object.entries(entry)) {
					if (isPermissionAction(action)) validPairs.push([pattern, action]);
				}
				if (validPairs.length === 0) continue;

				const prev = merged.get(permission);
				if (prev?.kind === "map") {
					for (const [pattern, action] of validPairs) {
						layerCount += 1;
						const prevLeaf = prev.leaves.get(pattern);
						const shadowed = prevLeaf ? [...prevLeaf.shadowed, leafToShadowedRule(prevLeaf)] : [];
						prev.leaves.set(pattern, makeLeaf(source, permission, pattern, action, shadowed));
					}
				} else {
					const replacedScalar = prev?.kind === "scalar" ? collectEntryRules(prev) : [];
					const leaves = new Map<string, MergedPermLeaf>();
					for (const [pattern, action] of validPairs) {
						layerCount += 1;
						const shadowed = pattern === "*" ? [...replacedScalar] : [];
						leaves.set(pattern, makeLeaf(source, permission, pattern, action, shadowed));
					}
					merged.set(permission, { kind: "map", leaves });
				}
			}
		}

		countsByLayer.set(source.layer, layerCount);
	}

	const active: MergedPermLeaf[] = [];
	for (const entry of merged.values()) {
		if (entry.kind === "scalar") {
			active.push(entry.leaf);
		} else {
			for (const leaf of entry.leaves.values()) {
				active.push(leaf);
			}
		}
	}

	return { active, countsByLayer };
}

function buildEffectivePermissions(
	allRules: readonly SourcedPermissionRule[],
	mergeShadowedById: ReadonlyMap<string, readonly SourcedPermissionRule[]>,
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
		const combinedShadowed: SourcedPermissionRule[] = [];
		for (const member of group.slice(0, -1)) {
			combinedShadowed.push(...(mergeShadowedById.get(member.id) ?? []), member);
		}
		combinedShadowed.push(...(mergeShadowedById.get(winner.id) ?? []));
		exactShadowedMap.set(key, combinedShadowed);
	}

	exactWinners.sort((a, b) => a.order - b.order);

	// Determine whether any higher-precedence rule completely supersedes each exact winner.
	const coveredByWinnerId = new Map<string, SourcedPermissionRule>();
	const wildcardShadowedByWinnerId = new Map<string, SourcedPermissionRule[]>();

	for (const rule of exactWinners) {
		let coveringWinner: SourcedPermissionRule | undefined;
		for (const later of exactWinners) {
			if (later.order <= rule.order) continue;
			if (!globCovers(later.permission, rule.permission)) continue;
			if (globCovers(later.pattern, rule.pattern)) {
				coveringWinner = later;
			}
		}
		if (coveringWinner) {
			coveredByWinnerId.set(rule.id, coveringWinner);
			const key = `${rule.permission}\0${rule.pattern}`;
			const list = wildcardShadowedByWinnerId.get(coveringWinner.id) ?? [];
			list.push(...(exactShadowedMap.get(key) ?? []), rule);
			wildcardShadowedByWinnerId.set(coveringWinner.id, list);
		}
	}

	// Keep only true active winning rules at top level; every superseded rule is
	// attached as a crossed-out loser directly under its winning rule.
	const winners: EffectivePermissionRule[] = [];
	for (const rule of exactWinners) {
		if (coveredByWinnerId.has(rule.id)) continue;
		const key = `${rule.permission}\0${rule.pattern}`;
		const seenIds = new Set<string>();
		const shadowed: SourcedPermissionRule[] = [];
		for (const candidate of [
			...(exactShadowedMap.get(key) ?? []),
			...(wildcardShadowedByWinnerId.get(rule.id) ?? []),
		]) {
			if (seenIds.has(candidate.id)) continue;
			seenIds.add(candidate.id);
			shadowed.push(candidate);
		}
		shadowed.sort(
			(a, b) => LAYER_META[a.layer].rank - LAYER_META[b.layer].rank || a.order - b.order,
		);
		winners.push({ ...rule, shadowed });
	}

	// Order winners L1 → L8 so the list mirrors the top-to-bottom precedence stack.
	winners.sort((a, b) => LAYER_META[a.layer].rank - LAYER_META[b.layer].rank || a.order - b.order);
	return winners;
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

			entries.sort(
				(a, b) =>
					LAYER_META[a.winningLayer].rank - LAYER_META[b.winningLayer].rank ||
					a.key.localeCompare(b.key),
			);

			return { name: sectionName, kind: "map" as const, entries };
		}

		if (Array.isArray(lastValue)) {
			if (CONCAT_LIST_SECTIONS.has(sectionName)) {
				// Kilo concatenates and deduplicates `plugin` and `instructions` across layers.
				const byKey = new Map<
					string,
					{
						value: unknown;
						winningLayer: LayerId;
						owner?: string;
						contributions: ConfigEntryContribution[];
					}
				>();
				for (const item of rawContributions) {
					if (!Array.isArray(item.value)) continue;
					for (const element of item.value) {
						const key = concatListItemKey(element);
						const owner = item.ownerFor?.(sectionName, key);
						const contrib: ConfigEntryContribution = {
							layer: item.layer,
							...(owner ? { owner } : {}),
							value: element,
						};
						const existing = byKey.get(key);
						if (existing) {
							existing.value = element;
							existing.winningLayer = item.layer;
							if (owner) existing.owner = owner;
							existing.contributions.push(contrib);
						} else {
							byKey.set(key, {
								value: element,
								winningLayer: item.layer,
								...(owner ? { owner } : {}),
								contributions: [contrib],
							});
						}
					}
				}
				const entries: MergedConfigEntry[] = [...byKey.entries()].map(([key, item]) => ({
					key,
					value: item.value,
					winningLayer: item.winningLayer,
					...(item.owner ? { owner: item.owner } : {}),
					contributions: item.contributions,
				}));
				return { name: sectionName, kind: "list" as const, entries };
			}

			// Other array keys (e.g. `disabled_providers`, `enabled_providers`) are replaced by higher layers.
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
				kind: "list" as const,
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

const LIVE_SERVER_NOTE = "Loaded by kilo serve (GET /config)";
const ENV_OR_FILE_PLACEHOLDER = /\{(?:env|file):[^}]+\}/;

/**
 * Stable identity key for elements inside concatenated list sections (`plugin`, `instructions`):
 * plain strings key by value, Kilo plugin tuples `[spec, options]` key by specifier, and
 * arbitrary structured values key by canonical JSON so list ordering shifts never collide.
 */
function concatListItemKey(element: unknown): string {
	if (typeof element === "string") return element;
	if (Array.isArray(element) && typeof element[0] === "string") return element[0];
	try {
		return JSON.stringify(element);
	} catch {
		return String(element);
	}
}

function highestWinningLayer(entries: readonly MergedConfigEntry[]): LayerId {
	let winner: LayerId = entries[0]?.winningLayer ?? "builtin";
	for (const entry of entries) {
		if (LAYER_META[entry.winningLayer].rank > LAYER_META[winner].rank) {
			winner = entry.winningLayer;
		}
	}
	return winner;
}

function isEmptyContainer(value: unknown): boolean {
	if (Array.isArray(value)) return value.length === 0;
	if (isPlainRecord(value)) return Object.keys(value).length === 0;
	return false;
}

/**
 * Compares a live `GET /config` value against a disk L2–L5 value, treating
 * `{env:...}` / `{file:...}` placeholders on disk as resolved rather than drifted.
 */
function valuesMatchModuloEnv(liveVal: unknown, diskVal: unknown): boolean {
	if (
		typeof diskVal === "string" &&
		ENV_OR_FILE_PLACEHOLDER.test(diskVal) &&
		typeof liveVal === "string"
	) {
		return true;
	}
	if (Array.isArray(liveVal) && Array.isArray(diskVal)) {
		return (
			liveVal.length === diskVal.length &&
			liveVal.every((item, idx) => valuesMatchModuloEnv(item, diskVal[idx]))
		);
	}
	if (isPlainRecord(liveVal) && isPlainRecord(diskVal)) {
		const liveKeys = Object.keys(liveVal);
		const diskKeys = Object.keys(diskVal);
		if (liveKeys.length !== diskKeys.length) return false;
		return liveKeys.every(
			(key) => key in diskVal && valuesMatchModuloEnv(liveVal[key], diskVal[key]),
		);
	}
	return Object.is(liveVal, diskVal);
}

function compareSectionNames(a: string, b: string): number {
	const ia = KNOWN_SECTION_ORDER.indexOf(a as (typeof KNOWN_SECTION_ORDER)[number]);
	const ib = KNOWN_SECTION_ORDER.indexOf(b as (typeof KNOWN_SECTION_ORDER)[number]);
	if (ia !== -1 && ib !== -1) return ia - ib;
	if (ia !== -1) return -1;
	if (ib !== -1) return 1;
	return a.localeCompare(b);
}

function buildServerOnlySection(sectionName: string, liveVal: unknown): ConfigSectionView {
	if (isPlainRecord(liveVal)) {
		const entries: MergedConfigEntry[] = Object.keys(liveVal)
			.sort((a, b) => a.localeCompare(b))
			.map((key) => ({
				key,
				value: liveVal[key],
				winningLayer: "builtin" as const,
				contributions: [{ layer: "builtin" as const, value: liveVal[key] }],
				serverDrift: "server-only" as const,
				note: LIVE_SERVER_NOTE,
			}));
		return { name: sectionName, kind: "map", entries };
	}
	if (Array.isArray(liveVal)) {
		if (CONCAT_LIST_SECTIONS.has(sectionName)) {
			const entries: MergedConfigEntry[] = liveVal.map((element) => ({
				key: concatListItemKey(element),
				value: element,
				winningLayer: "builtin" as const,
				contributions: [{ layer: "builtin" as const, value: element }],
				serverDrift: "server-only" as const,
				note: LIVE_SERVER_NOTE,
			}));
			return { name: sectionName, kind: "list", entries };
		}
		return {
			name: sectionName,
			kind: "list",
			entries: [
				{
					key: sectionName,
					value: liveVal,
					winningLayer: "builtin",
					contributions: [{ layer: "builtin", value: liveVal }],
					serverDrift: "server-only",
					note: LIVE_SERVER_NOTE,
				},
			],
		};
	}
	return {
		name: sectionName,
		kind: "scalar",
		entries: [
			{
				key: sectionName,
				value: liveVal,
				winningLayer: "builtin",
				contributions: [{ layer: "builtin", value: liveVal }],
				serverDrift: "server-only",
				note: LIVE_SERVER_NOTE,
			},
		],
	};
}

/**
 * Reconciles disk-merged L2–L5 config sections against the running server's
 * redacted `GET /config` payload so the Config tab always shows the actual
 * effective server values while preserving L2–L5 provenance and highlighting drift.
 */
function reconcileConfigWithLiveServer(
	diskSections: readonly ConfigSectionView[],
	liveConfig: Record<string, unknown>,
): ConfigSectionView[] {
	const diskByName = new Map(diskSections.map((section) => [section.name, section]));
	const allNames = new Set<string>(diskByName.keys());
	for (const key of Object.keys(liveConfig)) {
		if (key === "permission" || key === "$schema") continue;
		if (!diskByName.has(key) && isEmptyContainer(liveConfig[key])) continue;
		allNames.add(key);
	}

	const orderedNames = [...allNames].sort(compareSectionNames);
	const result: ConfigSectionView[] = [];

	for (const sectionName of orderedNames) {
		const diskSection = diskByName.get(sectionName);
		const hasLive = sectionName in liveConfig;
		const liveVal = liveConfig[sectionName];

		if (!diskSection) {
			if (hasLive) result.push(buildServerOnlySection(sectionName, liveVal));
			continue;
		}

		if (!hasLive) {
			result.push({
				...diskSection,
				entries: diskSection.entries.map((entry) => ({
					...entry,
					serverDrift: "disk-only" as const,
				})),
			});
			continue;
		}

		if (diskSection.kind === "map" && isPlainRecord(liveVal)) {
			const reconciledEntries: MergedConfigEntry[] = [];
			const seenKeys = new Set<string>();
			for (const entry of diskSection.entries) {
				seenKeys.add(entry.key);
				if (!(entry.key in liveVal)) {
					reconciledEntries.push({ ...entry, serverDrift: "disk-only" });
				} else if (valuesMatchModuloEnv(liveVal[entry.key], entry.value)) {
					reconciledEntries.push({ ...entry, value: liveVal[entry.key] });
				} else {
					reconciledEntries.push({
						...entry,
						value: liveVal[entry.key],
						diskValue: entry.value,
						serverDrift: "value-differs",
					});
				}
			}
			for (const key of Object.keys(liveVal).sort((a, b) => a.localeCompare(b))) {
				if (seenKeys.has(key)) continue;
				reconciledEntries.push({
					key,
					value: liveVal[key],
					winningLayer: "builtin",
					contributions: [{ layer: "builtin", value: liveVal[key] }],
					serverDrift: "server-only",
					note: LIVE_SERVER_NOTE,
				});
			}
			reconciledEntries.sort(
				(a, b) =>
					LAYER_META[a.winningLayer].rank - LAYER_META[b.winningLayer].rank ||
					a.key.localeCompare(b.key),
			);
			result.push({ name: sectionName, kind: "map", entries: reconciledEntries });
			continue;
		}

		if (
			diskSection.kind === "list" &&
			CONCAT_LIST_SECTIONS.has(sectionName) &&
			Array.isArray(liveVal)
		) {
			const diskByKey = new Map(diskSection.entries.map((entry) => [entry.key, entry]));
			const liveKeys = new Set<string>();
			const entries: MergedConfigEntry[] = [];
			for (const element of liveVal) {
				const key = concatListItemKey(element);
				if (liveKeys.has(key)) continue;
				liveKeys.add(key);
				const diskEntry = diskByKey.get(key);
				if (diskEntry) {
					if (valuesMatchModuloEnv(element, diskEntry.value)) {
						entries.push({ ...diskEntry, value: element });
					} else {
						entries.push({
							...diskEntry,
							value: element,
							diskValue: diskEntry.value,
							serverDrift: "value-differs",
						});
					}
				} else {
					entries.push({
						key,
						value: element,
						winningLayer: "builtin",
						contributions: [{ layer: "builtin", value: element }],
						serverDrift: "server-only",
						note: LIVE_SERVER_NOTE,
					});
				}
			}
			for (const diskEntry of diskSection.entries) {
				if (!liveKeys.has(diskEntry.key)) {
					entries.push({ ...diskEntry, serverDrift: "disk-only" });
				}
			}
			result.push({ name: sectionName, kind: "list", entries });
			continue;
		}

		// Handle shape mismatches where disk has a multi-entry map or concat list
		// while the running server has a scalar/different shape (e.g. `lsp: false`).
		if (
			(diskSection.kind === "map" && !isPlainRecord(liveVal)) ||
			(diskSection.kind === "list" &&
				CONCAT_LIST_SECTIONS.has(sectionName) &&
				!Array.isArray(liveVal))
		) {
			const fullDiskValue =
				diskSection.kind === "map"
					? Object.fromEntries(diskSection.entries.map((entry) => [entry.key, entry.value]))
					: diskSection.entries.map((entry) => entry.value);
			const winningLayer = highestWinningLayer(diskSection.entries);
			result.push({
				name: sectionName,
				kind: Array.isArray(liveVal) ? "list" : isPlainRecord(liveVal) ? "map" : "scalar",
				entries: [
					{
						key: sectionName,
						value: liveVal,
						diskValue: fullDiskValue,
						winningLayer,
						contributions: [{ layer: winningLayer, value: fullDiskValue }],
						serverDrift: "value-differs",
					},
				],
			});
			continue;
		}

		const firstDisk = diskSection.entries[0];
		if (!firstDisk) {
			result.push(buildServerOnlySection(sectionName, liveVal));
			continue;
		}
		if (valuesMatchModuloEnv(liveVal, firstDisk.value)) {
			result.push({
				...diskSection,
				entries: [{ ...firstDisk, value: liveVal }],
			});
		} else {
			result.push({
				...diskSection,
				entries: [
					{
						...firstDisk,
						value: liveVal,
						diskValue: firstDisk.value,
						serverDrift: "value-differs",
					},
				],
			});
		}
	}

	return result;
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
	const mergeShadowedById = new Map<string, readonly SourcedPermissionRule[]>();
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
			readonly mergeShadowed?: readonly SourcedPermissionRule[];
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
		if (rule.mergeShadowed && rule.mergeShadowed.length > 0) {
			mergeShadowedById.set(id, rule.mergeShadowed);
		}
	};

	// Layers 2–5: Deep-merged top-level config.permission (exact Kilo key-order & replacement semantics)
	const mergedTopLevel = mergePermissionLayers(
		[
			{ layer: "user-global", raw: snapshot.userGlobal.config?.permission },
			{ layer: "project", raw: snapshot.project?.config?.permission },
			{
				layer: "config-dir",
				raw: snapshot.configDir.config?.permission,
				ownerFor: (permission) => snapshot.configDir.owners[`permission:${permission}`],
			},
			{
				layer: "inline-content",
				raw: snapshot.inlineContent.config.permission,
				ownerFor: (permission) =>
					resolveToolOwner(permission, toolsByWireName).owner ?? "kilo.core",
			},
		],
		toolsByWireName,
	);

	// Layer 6 config sources: agent.<name>.permission deep-merged across Layers 2–5
	const agentSources: Array<{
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
	const mergedAgent = mergePermissionLayers(
		agentSources
			.filter((entry) => entry.raw !== undefined)
			.map((entry) => {
				agentRawPermissionObjects[entry.sourceLayer] = entry.raw;
				return {
					layer: "agent" as const,
					raw: entry.raw,
					ownerFor: (permission: string) =>
						resolveToolOwner(permission, toolsByWireName).owner ?? entry.owner,
					note: `agent.${agent}.permission (from ${entry.sourceLayer})`,
				};
			}),
		toolsByWireName,
	);

	const liveServerConfig =
		snapshot.liveConfig.status === "loaded" ? snapshot.liveConfig.config : null;
	const liveTopLevelLeaves = liveServerConfig?.permission
		? mergePermissionLayers(
				[{ layer: "inline-content", raw: liveServerConfig.permission }],
				toolsByWireName,
			).active
		: [];
	const liveAgentRawPermission = extractAgentPermissionFromConfig(liveServerConfig, agent);
	const liveAgentConfigLeaves =
		liveAgentRawPermission !== undefined
			? mergePermissionLayers([{ layer: "agent", raw: liveAgentRawPermission }], toolsByWireName)
					.active
			: [];

	const liveAgent =
		snapshot.agents.status === "loaded"
			? snapshot.agents.agents.find((entry) => entry.name === agent)
			: undefined;
	const decomposedLive = liveAgent
		? decomposeLiveAgentPermissions(
				liveAgent,
				mergedTopLevel.active,
				mergedAgent.active,
				snapshot.inlineContent.source,
				liveTopLevelLeaves,
				liveAgentConfigLeaves,
			)
		: null;

	// Layer 1: Built-in Kilo defaults (live pre-config agent defaults when available, else static fallback)
	const liveL1Rules = decomposedLive?.hasLiveL1 ? decomposedLive.l1Rules : null;
	if (liveL1Rules) {
		for (const rule of liveL1Rules) {
			const note = BUILTIN_RULE_NOTES[`${rule.permission}\0${rule.pattern}`];
			pushRule("builtin", { ...rule, ...(note ? { note } : {}) });
		}
	} else {
		for (const rule of BUILTIN_DEFAULT_RULES) {
			pushRule("builtin", rule);
		}
	}
	const builtinPermCount = liveL1Rules ? liveL1Rules.length : BUILTIN_DEFAULT_RULES.length;

	// Push Layers 2–5 after Layer 1
	for (const leaf of mergedTopLevel.active) {
		pushRule(leaf.layer, {
			permission: leaf.permission,
			pattern: leaf.pattern,
			action: leaf.action,
			...(leaf.owner ? { owner: leaf.owner } : {}),
			...(leaf.toolKey ? { toolKey: leaf.toolKey } : {}),
			...(leaf.toolTitle ? { toolTitle: leaf.toolTitle } : {}),
			...(leaf.note ? { note: leaf.note } : {}),
			mergeShadowed: leaf.shadowed,
		});
	}

	const userGlobalPermCount = mergedTopLevel.countsByLayer.get("user-global") ?? 0;
	const projectPermCount = mergedTopLevel.countsByLayer.get("project") ?? 0;
	const configDirPermCount = mergedTopLevel.countsByLayer.get("config-dir") ?? 0;
	const inlinePermCount = mergedTopLevel.countsByLayer.get("inline-content") ?? 0;

	// Layer 6: Per-agent overrides in exact Kilo evaluation order:
	//   1) built-in / definition agent overrides applied after top-level config
	//   2) agent.<name>.permission from config files (L2–L5)
	//   3) non-overridable built-in agent guardrails re-applied after agent.<name>.permission
	const preConfigRules = decomposedLive?.preConfig ?? [];
	const guardrailRules = decomposedLive?.guardrails ?? [];
	const preConfigNote =
		liveAgent?.native === false ? "Agent definition override" : "Built-in agent override";
	for (const rule of preConfigRules) {
		const toolMeta = resolveToolOwner(rule.permission, toolsByWireName);
		pushRule("agent", {
			...rule,
			...(toolMeta.owner ? { owner: toolMeta.owner } : {}),
			...(toolMeta.toolKey ? { toolKey: toolMeta.toolKey } : {}),
			...(toolMeta.toolTitle ? { toolTitle: toolMeta.toolTitle } : {}),
			note: preConfigNote,
		});
	}
	for (const leaf of mergedAgent.active) {
		pushRule("agent", {
			permission: leaf.permission,
			pattern: leaf.pattern,
			action: leaf.action,
			...(leaf.owner ? { owner: leaf.owner } : {}),
			...(leaf.toolKey ? { toolKey: leaf.toolKey } : {}),
			...(leaf.toolTitle ? { toolTitle: leaf.toolTitle } : {}),
			...(leaf.note ? { note: leaf.note } : {}),
			mergeShadowed: leaf.shadowed,
		});
	}
	for (const rule of guardrailRules) {
		const toolMeta = resolveToolOwner(rule.permission, toolsByWireName);
		pushRule("agent", {
			...rule,
			...(toolMeta.owner ? { owner: toolMeta.owner } : {}),
			...(toolMeta.toolKey ? { toolKey: toolMeta.toolKey } : {}),
			...(toolMeta.toolTitle ? { toolTitle: toolMeta.toolTitle } : {}),
			note: "Built-in agent guardrail",
		});
	}
	const builtInAgentPermCount = preConfigRules.length + guardrailRules.length;
	const configAgentPermCount = mergedAgent.active.length;
	const agentPermCount = builtInAgentPermCount + configAgentPermCount;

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

	const agentLayerMeta = (): {
		readonly status: LayerStatus;
		readonly note: string;
		readonly rawRedacted: string | null;
		readonly parseError?: string;
	} => {
		const kindLabel = liveAgent?.native === false ? "definition" : "built-in";
		let rawRedacted: string | null = null;
		if (builtInAgentPermCount > 0) {
			const payload: Record<string, unknown> = {
				...(preConfigRules.length > 0
					? {
							[liveAgent?.native === false ? "definitionOverrides" : "builtInOverrides"]:
								preConfigRules,
						}
					: {}),
				...(configAgentPermCount > 0 ? { configOverrides: agentRawPermissionObjects } : {}),
				...(guardrailRules.length > 0 ? { guardrails: guardrailRules } : {}),
			};
			rawRedacted = JSON.stringify(payload, undefined, 2);
		} else if (configAgentPermCount > 0) {
			rawRedacted = JSON.stringify(agentRawPermissionObjects, undefined, 2);
		}

		if (agentPermCount > 0) {
			const note =
				builtInAgentPermCount > 0 && configAgentPermCount > 0
					? `${agentPermCount} overrides for ${agent} (${builtInAgentPermCount} ${kindLabel} · ${configAgentPermCount} config)`
					: builtInAgentPermCount > 0
						? `${builtInAgentPermCount} ${kindLabel} override${builtInAgentPermCount === 1 ? "" : "s"} for ${agent}`
						: `${configAgentPermCount} config override${configAgentPermCount === 1 ? "" : "s"} for ${agent}`;
			return { status: "active", note, rawRedacted };
		}
		if (snapshot.agents.status === "server-stopped") {
			return {
				status: "empty",
				note: "Kilo server is stopped (built-in agent overrides unavailable)",
				rawRedacted: null,
			};
		}
		if (snapshot.agents.status === "unavailable") {
			const error = snapshot.agents.error ?? "Unavailable";
			return { status: "error", note: error, rawRedacted: null, parseError: error };
		}
		return {
			status: "empty",
			note: `No per-agent overrides for ${agent}`,
			rawRedacted: null,
		};
	};

	const diskConfigSections = buildConfigSections([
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
	const configSections =
		snapshot.liveConfig.status === "loaded" && snapshot.liveConfig.config
			? reconcileConfigWithLiveServer(diskConfigSections, snapshot.liveConfig.config)
			: diskConfigSections;
	const builtinConfigSectionCount = configSections.filter((section) =>
		section.entries.some((entry) => entry.winningLayer === "builtin"),
	).length;

	const agentMeta = agentLayerMeta();
	const sessionMeta = sessionStatus();

	const layers: LayerSummary[] = [
		{
			...LAYER_META.builtin,
			description: liveL1Rules
				? `Lowest precedence — built-in Kilo defaults for ${agent} (from running kilo serve).`
				: 'Lowest precedence — default agent rules (MCP tools default to "allow").',
			status: "active",
			permissionCount: builtinPermCount,
			configSectionCount: builtinConfigSectionCount,
			rawRedacted: liveL1Rules
				? JSON.stringify(liveL1Rules, undefined, 2)
				: JSON.stringify(BUILTIN_RAW_CONFIG, undefined, 2),
		},
		{
			...LAYER_META["user-global"],
			description: 'Shared with Kilo CLI & VS Code — where Kilo persists "Always allow" rules.',
			status: fileLayerStatus(snapshot.userGlobal, userGlobalPermCount, userGlobalSections.length),
			path: snapshot.userGlobal.path,
			...(snapshot.userGlobal.files ? { files: snapshot.userGlobal.files } : {}),
			canReveal: snapshot.userGlobal.exists,
			permissionCount: userGlobalPermCount,
			configSectionCount: userGlobalSections.length,
			rawRedacted: snapshot.userGlobal.rawRedacted,
			...(snapshot.userGlobal.parseError ? { parseError: snapshot.userGlobal.parseError } : {}),
		},
		{
			...LAYER_META.project,
			description: "Workspace-level .kilo/kilo.json(c) or opencode.json(c) (up to git root).",
			status: snapshot.project
				? fileLayerStatus(snapshot.project, projectPermCount, projectSections.length)
				: "unselected",
			...(snapshot.project
				? {
						path: snapshot.project.path,
						...(snapshot.project.files ? { files: snapshot.project.files } : {}),
						canReveal: snapshot.project.exists,
						...(snapshot.project.parseError ? { parseError: snapshot.project.parseError } : {}),
					}
				: { statusNote: "Select a workspace folder to inspect project config" }),
			permissionCount: projectPermCount,
			configSectionCount: projectSections.length,
			rawRedacted: snapshot.project?.rawRedacted ?? null,
		},
		{
			...LAYER_META["config-dir"],
			description:
				"Desktop's app-owned kilo.jsonc, annotated with plugin ownership from .kilo-desktop-ownership.json.",
			status: fileLayerStatus(snapshot.configDir, configDirPermCount, configDirSections.length),
			path: snapshot.configDir.path,
			canReveal: snapshot.configDir.exists,
			permissionCount: configDirPermCount,
			configSectionCount: configDirSections.length,
			rawRedacted: snapshot.configDir.rawRedacted,
			...(snapshot.configDir.parseError ? { parseError: snapshot.configDir.parseError } : {}),
		},
		{
			...LAYER_META["inline-content"],
			description:
				snapshot.inlineContent.source === "live"
					? "Desktop's live inline env config passed to the running kilo serve spawn."
					: "Preview of Desktop's inline env config (kilo serve is currently stopped).",
			status: inlinePermCount + inlineSections.length > 0 ? "active" : "empty",
			statusNote:
				snapshot.inlineContent.source === "live" ? "Live from running server" : "Preview (stopped)",
			permissionCount: inlinePermCount,
			configSectionCount: inlineSections.length,
			rawRedacted: snapshot.inlineContent.rawRedacted,
		},
		{
			...LAYER_META.agent,
			label: `Per-agent (${agent})`,
			shortLabel: `${LAYER_META.agent.shortLabel}: ${agent}`,
			description: `Built-in agent overrides and agent.${agent}.permission rules override top-level permission blocks.`,
			status: agentMeta.status,
			statusNote: agentMeta.note,
			permissionCount: agentPermCount,
			configSectionCount: 0,
			rawRedacted: agentMeta.rawRedacted,
			...(agentMeta.parseError ? { parseError: agentMeta.parseError } : {}),
		},
		{
			...LAYER_META.session,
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
			...LAYER_META["runtime-approved"],
			description:
				'Highest precedence — "Always allow" clicks in the active workspace instance (not queryable via API; lost on kilo serve restart).',
			status: "runtime-only",
			statusNote: "Runtime-only · not queryable via API",
			permissionCount: 0,
			configSectionCount: 0,
			rawRedacted: null,
		},
	];

	const availableAgents = discoverAvailableAgents(
		snapshot.agents.status === "loaded" ? snapshot.agents.agents : [],
		[
			snapshot.userGlobal.config,
			snapshot.project?.config ?? null,
			snapshot.configDir.config,
			snapshot.inlineContent.config,
		],
	);

	return {
		agent,
		availableAgents,
		layers,
		allPermissionRules: allRules,
		effectivePermissions: buildEffectivePermissions(allRules, mergeShadowedById),
		configSections,
		liveConfig: snapshot.liveConfig,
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

/** Filters effective permission rules to those won or shadowed by a specific layer. */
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
