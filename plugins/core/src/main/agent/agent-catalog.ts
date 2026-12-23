import { KernelError, type PluginSdk } from "@kilo-desktop/kernel";

import {
	AgentCatalog,
	KiloServer,
	type AgentCatalogSnapshot,
	type CatalogAgent,
	type CatalogAgentMode,
	type CatalogCommand,
	type CatalogCommandSource,
	type CatalogMcpServer,
	type CatalogMcpStatusValue,
	type CatalogSkill,
} from "../../contracts";
import type { ConversationsService, RawAgentCatalog } from "./conversations";

/**
 * Provides the read-only `kilo.core/agent-catalog` domain object.
 *
 * Ownership & invariants:
 * - Reads skills, commands, agents and live MCP server status through
 *   `ConversationsService`'s shared client (no new connection, no credentials).
 * - Strips prompt/content fields (`skill.content`, `command.template`,
 *   `agent.prompt`, `agent.permission`, `agent.options`), caps MCP error text
 *   at 500 chars, fills omitted wire fields with null/false defaults, and
 *   sorts all four lists by `name` ascending.
 * - Keeps a short TTL cache (`<= 10 s`) keyed by directory with in-flight
 *   coalescing, cleared when the server stops or MCP tools change.
 */

const DEFAULT_CATALOG_TTL_MS = 5_000;
const MAX_ERROR_MESSAGE_LENGTH = 500;

const COMMAND_SOURCES = new Set<CatalogCommandSource>(["command", "mcp", "skill"]);
const AGENT_MODES = new Set<CatalogAgentMode>(["primary", "subagent", "all"]);
const MCP_STATUSES = new Set<CatalogMcpStatusValue>([
	"connected",
	"disabled",
	"failed",
	"needs_auth",
	"needs_client_registration",
]);

export interface AgentCatalogOptions {
	readonly now?: () => number;
	readonly ttlMs?: number;
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

const asRecord = (value: unknown): Record<string, unknown> | undefined =>
	typeof value === "object" && value !== null ? (value as Record<string, unknown>) : undefined;

const asNonEmptyString = (value: unknown): string | undefined =>
	typeof value === "string" && value.length > 0 ? value : undefined;

const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function capErrorMessage(message: string): string {
	return message.length > MAX_ERROR_MESSAGE_LENGTH
		? `${message.slice(0, MAX_ERROR_MESSAGE_LENGTH - 1)}…`
		: message;
}

/** Sanitizes and sorts a raw server catalog payload into the public `AgentCatalog` contract shape. */
export function mapAgentCatalog(
	directory: string | null,
	raw: RawAgentCatalog,
	computedAt: number,
): AgentCatalogSnapshot {
	const skills: CatalogSkill[] = [];
	if (Array.isArray(raw?.skills)) {
		for (const rawEntry of raw.skills) {
			const entry = asRecord(rawEntry);
			if (!entry) continue;
			const name = asNonEmptyString(entry.name);
			if (!name) continue;
			skills.push({
				name,
				description: typeof entry.description === "string" ? entry.description : null,
				location: typeof entry.location === "string" ? entry.location : "",
				trusted: typeof entry.trusted === "boolean" ? entry.trusted : null,
			});
		}
	}
	skills.sort((a, b) => compareStrings(a.name, b.name));

	const commands: CatalogCommand[] = [];
	if (Array.isArray(raw?.commands)) {
		for (const rawEntry of raw.commands) {
			const entry = asRecord(rawEntry);
			if (!entry) continue;
			const name = asNonEmptyString(entry.name);
			if (!name) continue;
			const source: CatalogCommandSource =
				typeof entry.source === "string" &&
				COMMAND_SOURCES.has(entry.source as CatalogCommandSource)
					? (entry.source as CatalogCommandSource)
					: "command";
			commands.push({
				name,
				description: typeof entry.description === "string" ? entry.description : null,
				source,
				agent: typeof entry.agent === "string" ? entry.agent : null,
				model: typeof entry.model === "string" ? entry.model : null,
				subtask: typeof entry.subtask === "boolean" ? entry.subtask : false,
				hints: Array.isArray(entry.hints)
					? entry.hints.filter((hint): hint is string => typeof hint === "string")
					: [],
			});
		}
	}
	commands.sort((a, b) => compareStrings(a.name, b.name));

	const agents: CatalogAgent[] = [];
	if (Array.isArray(raw?.agents)) {
		for (const rawEntry of raw.agents) {
			const entry = asRecord(rawEntry);
			if (!entry) continue;
			const name = asNonEmptyString(entry.name);
			if (!name) continue;
			const mode: CatalogAgentMode =
				typeof entry.mode === "string" && AGENT_MODES.has(entry.mode as CatalogAgentMode)
					? (entry.mode as CatalogAgentMode)
					: "primary";
			const rawModel = asRecord(entry.model);
			const providerID = asNonEmptyString(rawModel?.providerID);
			const modelID = asNonEmptyString(rawModel?.modelID);
			agents.push({
				name,
				displayName: typeof entry.displayName === "string" ? entry.displayName : null,
				description: typeof entry.description === "string" ? entry.description : null,
				mode,
				source: typeof entry.source === "string" ? entry.source : null,
				native: typeof entry.native === "boolean" ? entry.native : false,
				hidden: typeof entry.hidden === "boolean" ? entry.hidden : false,
				deprecated: typeof entry.deprecated === "boolean" ? entry.deprecated : false,
				model: providerID && modelID ? { providerID, modelID } : null,
			});
		}
	}
	agents.sort((a, b) => compareStrings(a.name, b.name));

	const mcp: CatalogMcpServer[] = [];
	const rawMcp = asRecord(raw?.mcp);
	if (rawMcp) {
		for (const [name, rawEntry] of Object.entries(rawMcp)) {
			if (!name) continue;
			const entry = asRecord(rawEntry);
			const rawStatus = entry?.status;
			if (typeof rawStatus !== "string" || !MCP_STATUSES.has(rawStatus as CatalogMcpStatusValue)) {
				continue;
			}
			const error = asNonEmptyString(entry?.error);
			mcp.push({
				name,
				status: rawStatus as CatalogMcpStatusValue,
				error: error !== undefined ? capErrorMessage(error) : null,
			});
		}
	}
	mcp.sort((a, b) => compareStrings(a.name, b.name));

	return {
		directory,
		skills,
		commands,
		agents,
		mcp,
		computedAt,
	};
}

interface CatalogCacheEntry {
	readonly snapshot: AgentCatalogSnapshot;
	readonly expiresAt: number;
}

interface CatalogInflightEntry {
	readonly promise: Promise<AgentCatalogSnapshot>;
	readonly generation: number;
}

export function provideAgentCatalog(
	sdk: PluginSdk,
	conversations: ConversationsService,
	options: AgentCatalogOptions = {},
): void {
	const now = options.now ?? (() => Date.now());
	const ttlMs = options.ttlMs ?? DEFAULT_CATALOG_TTL_MS;

	sdk.domainObjects.provide(AgentCatalog, (ctx) => {
		const cache = new Map<string, CatalogCacheEntry>();
		const inflight = new Map<string, CatalogInflightEntry>();
		let generation = 0;
		let disposed = false;

		function pruneExpired(currentTime: number): void {
			for (const [key, entry] of cache) {
				if (currentTime >= entry.expiresAt) {
					cache.delete(key);
				}
			}
		}

		function invalidateAll(): void {
			generation += 1;
			cache.clear();
			inflight.clear();
		}

		function ensureServerReady(): void {
			const server = ctx.domainObjects.get(KiloServer);
			if (!server || server.getState().status !== "ready") {
				throw new KernelError("UNAVAILABLE", "The Kilo server is not ready.");
			}
		}

		return {
			initialState: {},
			methods: {
				async catalog(input) {
					ensureServerReady();
					const directory = input?.directory ?? null;
					const key = directory ?? "";

					const currentTime = now();
					pruneExpired(currentTime);
					const cached = cache.get(key);
					if (cached && currentTime < cached.expiresAt) {
						return cached.snapshot;
					}

					const gen = generation;
					const running = inflight.get(key);
					if (running && running.generation === gen) {
						return running.promise;
					}

					const promise = (async () => {
						try {
							const { client } = await conversations.connected();
							const raw = await client.catalog(directory ?? undefined);
							const computedAt = now();
							const snapshot = mapAgentCatalog(directory, raw, computedAt);
							if (!disposed && generation === gen && ttlMs > 0) {
								cache.set(key, { snapshot, expiresAt: computedAt + ttlMs });
							}
							return snapshot;
						} catch (error) {
							if (error instanceof KernelError) throw error;
							throw new KernelError(
								"UNAVAILABLE",
								`Could not read agent catalog: ${errorText(error)}`,
							);
						}
					})().finally(() => {
						if (inflight.get(key)?.promise === promise) {
							inflight.delete(key);
						}
					});

					inflight.set(key, { promise, generation: gen });
					return promise;
				},
			},
			start() {
				const unsubscribeEvents = conversations.onServerEvent((event) => {
					if (event.type === "mcp.tools.changed") {
						invalidateAll();
					}
				});

				ctx.domainObjects.track(KiloServer, {
					added(handle) {
						handle.subscribe((status) => {
							if (status.status !== "ready") {
								invalidateAll();
							}
						});
					},
					removed() {
						invalidateAll();
					},
				});

				ctx.onDispose(() => {
					disposed = true;
					unsubscribeEvents();
					cache.clear();
					inflight.clear();
				});
			},
		};
	});
}
