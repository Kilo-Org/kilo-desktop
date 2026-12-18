import { mkdir, open, readFile, unlink } from "node:fs/promises";
import path from "node:path";

import { writeFile as atomicWriteFile } from "atomically";
import { applyEdits, modify, parseTree, printParseErrorCode } from "jsonc-parser";
import isEqual from "lodash/isEqual.js";

import type { Node, ParseError } from "jsonc-parser";
import type { KiloLogger } from "./KiloServerManager.js";

export const KILO_CONFIG_FILENAME = "kilo.jsonc";
export const OWNERSHIP_SIDECAR_FILENAME = ".kilo-desktop-ownership.json";
const LEGACY_OWNERSHIP_SIDECAR_FILENAMES = [
	".anaconda-desktop-ownership.json",
	".anaconda-desktop-managed.json",
] as const;
const OBSOLETE_LOCAL_PROVIDER_ENTRY_NAME = "anaconda-local";
// Builds before the data version guard rewrite any other version as their own
// (4, or 5 from the Config Explorer on), keeping only the fields they know.
// Raise this only alongside the data version (apps/desktop dataVersion.ts),
// which keeps older builds off newer data; until then, add only fields they
// can safely drop.
const SIDECAR_SCHEMA_VERSION = 5;

export type KiloConfigEntry = Readonly<Record<string, unknown>>;
export type KiloMcpEntry = KiloConfigEntry;
export type KiloProviderEntry = KiloConfigEntry;
export type KiloOwnedMcpEntry = {
	readonly id: string;
	readonly sourceId: string | undefined;
};
export interface KiloConfigDirSnapshot {
	readonly directory: string;
	readonly path: string;
	readonly exists: boolean;
	readonly parsed: Record<string, unknown> | null;
	readonly parseError?: string;
	readonly owners: Readonly<Record<string, string>>;
}
export type KiloPermissionAction = "allow" | "ask" | "deny";
/** The sections of Kilo's config whose entries Desktop writes, each entry owned by one source. */
export type KiloConfigSection =
	| "mcp"
	| "provider"
	| "permission"
	| "agent"
	| "command"
	| "compaction";
/** The sections holding scalar settings Desktop may default when the person set none. */
export type KiloDefaultSection = Extract<KiloConfigSection, "compaction">;
export type KiloScalarValue = string | number | boolean;
/** The sections whose entries are whole objects, written and pruned per source generically. */
export type KiloEntrySection = Extract<KiloConfigSection, "mcp" | "agent" | "command">;

export interface KiloEntryOptions {
	/** Takes over an existing entry Desktop doesn't own when it says so. */
	readonly adoptExisting?: (current: unknown) => boolean;
}

export type KiloConfigMutationOutcome =
	| { readonly kind: "written"; readonly reason: "created" | "updated" }
	| { readonly kind: "removed"; readonly reason: "explicit" }
	| {
			readonly kind: "skipped";
			readonly reason:
				| "entry-not-owned"
				| "owned-by-other-source"
				| "up-to-date"
				| "nothing-to-remove";
	  }
	| { readonly kind: "skipped-error"; readonly reason: string };

interface Sidecar {
	readonly version: number;
	readonly ownedEntryKeys: readonly string[];
	readonly owners: Readonly<Record<string, string>>;
	/** The value Desktop wrote for each owned default (`setDefault`); a different value is the person's. */
	readonly defaults?: Readonly<Record<string, KiloScalarValue>>;
	/**
	 * The value Desktop is about to write for an owned default, recorded before
	 * the config write and folded into `defaults` after it. A config holding it
	 * means that write landed but recording it was interrupted.
	 */
	readonly pending?: Readonly<Record<string, KiloScalarValue>>;
}

type ScalarRecordKey = "defaults" | "pending";

interface SidecarReadResult {
	readonly sidecar: Sidecar;
	readonly requiresMigration: boolean;
	/** Written by a newer build: read it, but never migrate or write it. */
	readonly newer?: boolean;
}

interface ExistingConfig {
	readonly text: string;
	readonly root: Node | undefined;
}

function noOwnership(): SidecarReadResult {
	return {
		sidecar: { version: SIDECAR_SCHEMA_VERSION, ownedEntryKeys: [], owners: {} },
		requiresMigration: false,
	};
}

function ownershipKey(section: KiloConfigSection, entryId: string): string {
	return `${section}:${entryId}`;
}

function isScalar(value: unknown): value is KiloScalarValue {
	return typeof value === "string" || typeof value === "number" || typeof value === "boolean";
}

/** Owned keys' recorded (or pending) scalar values; omitted when there are none. */
function withScalarRecord(sidecar: Sidecar, field: ScalarRecordKey, value: unknown): Sidecar {
	if (!value || typeof value !== "object" || Array.isArray(value)) return sidecar;
	const owned = new Set(sidecar.ownedEntryKeys);
	const record = Object.fromEntries(
		Object.entries(value).filter(
			(entry): entry is [string, KiloScalarValue] => owned.has(entry[0]) && isScalar(entry[1]),
		),
	);
	return Object.keys(record).length > 0 ? { ...sidecar, [field]: record } : sidecar;
}

function withScalarRecords(sidecar: Sidecar, parsed: Record<string, unknown>): Sidecar {
	return withScalarRecord(
		withScalarRecord(sidecar, "defaults", parsed.defaults),
		"pending",
		parsed.pending,
	);
}

/** The sidecar with `field` set to `record`, or without it when empty. */
function withRecord(
	sidecar: Sidecar,
	field: ScalarRecordKey,
	record: Readonly<Record<string, KiloScalarValue>>,
): Sidecar {
	const { [field]: _previous, ...rest } = sidecar;
	return Object.keys(record).length > 0 ? { ...rest, [field]: record } : rest;
}

function sidecarFromKeys(
	keys: readonly string[],
	ownersValue: unknown,
	transformOwnerKey: (key: string) => string,
): Sidecar {
	const ownedEntryKeys = Array.from(new Set(keys));
	const ownedEntryKeySet = new Set(ownedEntryKeys);
	const owners =
		ownersValue && typeof ownersValue === "object" && !Array.isArray(ownersValue)
			? Object.fromEntries(
					Object.entries(ownersValue)
						.map(([key, owner]) => [transformOwnerKey(key), owner] as const)
						.filter(
							(entry): entry is readonly [string, string] =>
								ownedEntryKeySet.has(entry[0]) && typeof entry[1] === "string",
						),
				)
			: {};
	return {
		version: SIDECAR_SCHEMA_VERSION,
		ownedEntryKeys,
		owners,
	};
}

function parseSidecar(
	raw: string,
	flatKey: "ownedEntryIds" | "managed",
): SidecarReadResult | undefined {
	try {
		const parsed: unknown = JSON.parse(raw);
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
		const parsedRecord = parsed as Record<string, unknown>;
		const version = typeof parsedRecord.version === "number" ? parsedRecord.version : 0;
		const keysValue = parsedRecord.ownedEntryKeys;
		const keys = Array.isArray(keysValue)
			? keysValue.filter((entry): entry is string => typeof entry === "string")
			: undefined;
		// Whatever shape a newer format has, it is never "owns nothing": that
		// would let this build overwrite or delete it.
		if (version > SIDECAR_SCHEMA_VERSION) {
			return {
				sidecar: withScalarRecords(
					sidecarFromKeys(keys ?? [], parsedRecord.owners, (key) => key),
					parsedRecord,
				),
				requiresMigration: false,
				newer: true,
			};
		}
		if (keys) {
			return {
				sidecar: withScalarRecords(
					sidecarFromKeys(keys, parsedRecord.owners, (key) => key),
					parsedRecord,
				),
				requiresMigration: version < SIDECAR_SCHEMA_VERSION,
			};
		}
		const entryIdsValue = parsedRecord[flatKey];
		if (!Array.isArray(entryIdsValue)) return undefined;
		const ownedEntryIds = entryIdsValue.filter(
			(entry): entry is string => typeof entry === "string",
		);
		return {
			sidecar: sidecarFromKeys(
				ownedEntryIds.map((entryId) => ownershipKey("mcp", entryId)),
				parsedRecord.owners,
				(entryId) => ownershipKey("mcp", entryId),
			),
			requiresMigration: true,
		};
	} catch {
		return undefined;
	}
}

type SidecarFileRead =
	| { readonly kind: "absent" }
	| { readonly kind: "unusable" }
	| { readonly kind: "parsed"; readonly result: SidecarReadResult };

async function readSidecarFile(
	filePath: string,
	flatKey: "ownedEntryIds" | "managed",
): Promise<SidecarFileRead> {
	let raw: string;
	try {
		raw = await readFile(filePath, "utf8");
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "ENOENT"
			? { kind: "absent" }
			: { kind: "unusable" };
	}
	const result = parseSidecar(raw, flatKey);
	return result ? { kind: "parsed", result } : { kind: "unusable" };
}

function legacyFlatKey(filename: string): "ownedEntryIds" | "managed" {
	return filename.endsWith("-managed.json") ? "managed" : "ownedEntryIds";
}

/** Adds legacy-owned keys and recorded values the current sidecar does not know; current wins. */
function mergeLegacyOwnership(current: Sidecar, legacy: Sidecar): Sidecar {
	const merged: Sidecar = {
		version: SIDECAR_SCHEMA_VERSION,
		ownedEntryKeys: Array.from(new Set([...current.ownedEntryKeys, ...legacy.ownedEntryKeys])),
		owners: { ...legacy.owners, ...current.owners },
	};
	return withRecord(
		withRecord(merged, "defaults", { ...legacy.defaults, ...current.defaults }),
		"pending",
		{ ...legacy.pending, ...current.pending },
	);
}

async function readSidecar(configDirectory: string): Promise<SidecarReadResult> {
	const current = await readSidecarFile(
		path.join(configDirectory, OWNERSHIP_SIDECAR_FILENAME),
		"ownedEntryIds",
	);
	// A corrupt or unreadable sidecar means Desktop owns nothing. This is the
	// conservative choice: never overwrite an entry whose ownership is unclear.
	if (current.kind === "unusable") return noOwnership();

	// Read together, folded in order: the first legacy sidecar found wins below.
	const legacySidecars = await Promise.all(
		LEGACY_OWNERSHIP_SIDECAR_FILENAMES.map((filename) =>
			readSidecarFile(path.join(configDirectory, filename), legacyFlatKey(filename)),
		),
	);

	if (current.kind === "parsed") {
		if (current.result.newer) return current.result;
		// A legacy sidecar beside the current one comes from an older build that
		// ran after the rename (e.g. switching branches that share a profile).
		// Its entries were still written by Desktop, so fold them in; ignoring
		// them orphans those entries in kilo.jsonc forever.
		let { sidecar, requiresMigration } = current.result;
		for (const legacy of legacySidecars) {
			if (legacy.kind !== "parsed") continue;
			sidecar = mergeLegacyOwnership(sidecar, legacy.result.sidecar);
			requiresMigration = true;
		}
		return { sidecar, requiresMigration };
	}

	for (const legacy of legacySidecars) {
		if (legacy.kind === "absent") continue;
		if (legacy.kind === "unusable") return noOwnership();
		return { sidecar: legacy.result.sidecar, requiresMigration: true };
	}
	return noOwnership();
}

async function writeSidecar(sidecarPath: string, sidecar: Sidecar): Promise<void> {
	if (sidecar.ownedEntryKeys.length === 0) {
		try {
			await unlink(sidecarPath);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		}
		return;
	}
	await atomicWriteFile(sidecarPath, `${JSON.stringify(sidecar, undefined, 2)}\n`, {
		encoding: "utf8",
	});
}

async function migrateSidecar(configDirectory: string, sidecar: Sidecar): Promise<void> {
	const ownershipPath = path.join(configDirectory, OWNERSHIP_SIDECAR_FILENAME);
	await writeSidecar(ownershipPath, sidecar);
	await Promise.all(
		LEGACY_OWNERSHIP_SIDECAR_FILENAMES.map(async (filename) => {
			try {
				await unlink(path.join(configDirectory, filename));
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
			}
		}),
	);
}

async function readExistingConfig(
	filePath: string,
): Promise<
	| { kind: "absent" }
	| { kind: "ok"; config: ExistingConfig }
	| { kind: "unparseable"; reason: string }
> {
	let raw: string;
	try {
		raw = await readFile(filePath, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return { kind: "absent" };
		throw error;
	}
	if (raw.trim() === "") return { kind: "ok", config: { text: raw, root: undefined } };
	const errors: ParseError[] = [];
	const root = parseTree(raw, errors, { allowTrailingComma: true, disallowComments: false });
	if (errors.length > 0) {
		const detail = errors
			.slice(0, 3)
			.map((error) => `${printParseErrorCode(error.error)}@${error.offset}`)
			.join(", ");
		return { kind: "unparseable", reason: `JSONC parse error(s): ${detail}` };
	}
	if (!root || root.type !== "object") {
		return {
			kind: "unparseable",
			reason: `top-level is not a JSON object (got ${root?.type ?? "empty"})`,
		};
	}
	return { kind: "ok", config: { text: raw, root } };
}

function nodeToValue(node: Node | undefined): unknown {
	if (!node) return undefined;
	if (node.type === "object") {
		const result: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
		for (const child of node.children ?? []) {
			if (child.type !== "property") continue;
			const [nameNode, valueNode] = child.children ?? [];
			if (!nameNode || nameNode.type !== "string" || !valueNode) continue;
			result[nameNode.value as string] = nodeToValue(valueNode);
		}
		return result;
	}
	if (node.type === "array") return (node.children ?? []).map((child) => nodeToValue(child));
	return node.value;
}

function readEntry(root: Node | undefined, section: KiloConfigSection, name: string): unknown {
	if (!root?.children) return undefined;
	const sectionProperty = root.children.find(
		(child) =>
			child.type === "property" &&
			child.children?.[0]?.type === "string" &&
			child.children[0].value === section,
	);
	const sectionNode = sectionProperty?.children?.[1];
	if (sectionNode?.type !== "object" || !sectionNode.children) return undefined;
	const entryProperty = sectionNode.children.find(
		(child) =>
			child.type === "property" &&
			child.children?.[0]?.type === "string" &&
			child.children[0].value === name,
	);
	return nodeToValue(entryProperty?.children?.[1]);
}

function applyModification(
	text: string,
	section: KiloConfigSection,
	entryName: string,
	value: unknown,
): string {
	let result = text || "{}\n";
	const edits = modify(result, [section, entryName], value, {
		formattingOptions: { insertSpaces: true, tabSize: 2 },
	});
	result = applyEdits(result, edits);
	return result.endsWith("\n") ? result : `${result}\n`;
}

function tryApplyModification(
	text: string,
	section: KiloConfigSection,
	entryName: string,
	value: unknown,
): { ok: true; text: string } | { ok: false; reason: string } {
	try {
		return { ok: true, text: applyModification(text, section, entryName, value) };
	} catch (error) {
		return {
			ok: false,
			reason: `jsonc modify() failed: ${error instanceof Error ? error.message : String(error)}`,
		};
	}
}

/**
 * Owns serialized mutations of Desktop's Kilo config and its ownership sidecar.
 * Unknown entries and JSONC formatting remain user-owned; only sidecar-owned
 * MCP, agent, command, provider, and permission entries may be updated or
 * removed, and MCP, agent and command entries may be enumerated by their
 * owning source. Scalar defaults (`setDefault`) are owned with the value
 * written, so a value the person changes is theirs; the value about to be
 * written is recorded as pending before the config write, so an interrupted
 * write and a person's edit stay distinguishable. Each section-qualified entry is bound to
 * the source that first claimed it. Flat historical ownership records are
 * migrated as MCP ownership. The queue prevents independent features and the
 * boot-time WebMCP initialization from losing each other's writes.
 */
export class KiloConfigManager {
	readonly #configDirectory: string;
	readonly #logger: Pick<KiloLogger, "info" | "warn" | "error">;
	#pending: Promise<void> = Promise.resolve();

	constructor(
		configDirectory: string,
		logger: Pick<KiloLogger, "info" | "warn" | "error"> = {
			info() {},
			warn() {},
			error() {},
		},
	) {
		this.#configDirectory = configDirectory;
		this.#logger = logger;
	}

	setEntry(
		section: KiloEntrySection,
		sourceId: string,
		entryName: string,
		entry: KiloConfigEntry,
		options?: KiloEntryOptions,
	): Promise<KiloConfigMutationOutcome> {
		const snapshot = structuredClone(entry);
		return this.#enqueue(() => this.#updateEntry(section, sourceId, entryName, snapshot, options));
	}

	removeEntry(
		section: KiloEntrySection,
		sourceId: string,
		entryName: string,
		options?: KiloEntryOptions,
	): Promise<KiloConfigMutationOutcome> {
		return this.#enqueue(() => this.#updateEntry(section, sourceId, entryName, undefined, options));
	}

	listOwnedEntryIds(section: KiloEntrySection, sourceId: string): Promise<readonly string[]> {
		return this.#enqueue(async () => {
			if (!sourceId.trim()) throw new Error(`${section} source id is empty`);
			const sidecarResult = await readSidecar(this.#configDirectory);
			if (sidecarResult.requiresMigration) {
				await migrateSidecar(this.#configDirectory, sidecarResult.sidecar);
			}
			const prefix = ownershipKey(section, "");
			return sidecarResult.sidecar.ownedEntryKeys
				.filter((key) => key.startsWith(prefix) && sidecarResult.sidecar.owners[key] === sourceId)
				.map((key) => key.slice(prefix.length));
		});
	}

	setMcpEntry(
		sourceId: string,
		entryName: string,
		entry: KiloMcpEntry,
		options?: KiloEntryOptions,
	): Promise<KiloConfigMutationOutcome> {
		return this.setEntry("mcp", sourceId, entryName, entry, options);
	}

	removeMcpEntry(
		sourceId: string,
		entryName: string,
		options?: KiloEntryOptions,
	): Promise<KiloConfigMutationOutcome> {
		return this.removeEntry("mcp", sourceId, entryName, options);
	}

	async listMcpEntries(): Promise<KiloOwnedMcpEntry[]> {
		await this.#pending;
		const sidecar = (await readSidecar(this.#configDirectory)).sidecar;
		return sidecar.ownedEntryKeys.flatMap((entry) => {
			const prefix = "mcp:";
			if (!entry.startsWith(prefix)) return [];
			return [{ id: entry.slice(prefix.length), sourceId: sidecar.owners[entry] }];
		});
	}

	/**
	 * Read-only snapshot of `kilo.jsonc` and `.kilo-desktop-ownership.json`
	 * without mutating or migrating disk state. Enforces an optional byte cap
	 * and converts read errors into a layer-level `parseError` instead of throwing.
	 */
	async readSnapshot(options?: { readonly maxBytes?: number }): Promise<KiloConfigDirSnapshot> {
		await this.#pending;
		const filePath = path.join(this.#configDirectory, KILO_CONFIG_FILENAME);
		const owners = await readSidecar(this.#configDirectory)
			.then((result) => ({ ...result.sidecar.owners }))
			.catch(() => ({}) as Record<string, string>);

		let raw: string;
		let handle: Awaited<ReturnType<typeof open>> | undefined;
		try {
			handle = await open(filePath, "r");
			const info = await handle.stat();
			if (!info.isFile()) {
				return {
					directory: this.#configDirectory,
					path: filePath,
					exists: true,
					parsed: null,
					parseError: "Could not read configuration file.",
					owners,
				};
			}
			if (options?.maxBytes !== undefined && info.size > options.maxBytes) {
				return {
					directory: this.#configDirectory,
					path: filePath,
					exists: true,
					parsed: null,
					parseError: `Config file exceeds ${options.maxBytes} byte inspection limit.`,
					owners,
				};
			}
			raw = await handle.readFile("utf8");
		} catch (error) {
			const code = (error as NodeJS.ErrnoException).code;
			if (code === "ENOENT" || code === "ENOTDIR") {
				return {
					directory: this.#configDirectory,
					path: filePath,
					exists: false,
					parsed: null,
					owners,
				};
			}
			return {
				directory: this.#configDirectory,
				path: filePath,
				exists: true,
				parsed: null,
				parseError: "Could not read configuration file.",
				owners,
			};
		} finally {
			await handle?.close();
		}

		if (raw.trim() === "") {
			return {
				directory: this.#configDirectory,
				path: filePath,
				exists: true,
				parsed: {},
				owners,
			};
		}

		const errors: ParseError[] = [];
		const root = parseTree(raw, errors, { allowTrailingComma: true, disallowComments: false });
		if (errors.length > 0) {
			const detail = errors
				.slice(0, 3)
				.map((error) => `${printParseErrorCode(error.error)}@${error.offset}`)
				.join(", ");
			return {
				directory: this.#configDirectory,
				path: filePath,
				exists: true,
				parsed: null,
				parseError: `JSONC parse error(s): ${detail}`,
				owners,
			};
		}
		if (!root || root.type !== "object") {
			return {
				directory: this.#configDirectory,
				path: filePath,
				exists: true,
				parsed: null,
				parseError: `top-level is not a JSON object (got ${root?.type ?? "empty"})`,
				owners,
			};
		}
		const value = nodeToValue(root);
		const parsed =
			value && typeof value === "object" && !Array.isArray(value)
				? (value as Record<string, unknown>)
				: {};
		return {
			directory: this.#configDirectory,
			path: filePath,
			exists: true,
			parsed,
			owners,
		};
	}

	setProviderEntry(
		sourceId: string,
		entryName: string,
		entry: KiloProviderEntry,
	): Promise<KiloConfigMutationOutcome> {
		const snapshot = structuredClone(entry);
		return this.#enqueue(() => this.#updateEntry("provider", sourceId, entryName, snapshot));
	}

	removeProviderEntry(sourceId: string, entryName: string): Promise<KiloConfigMutationOutcome> {
		return this.#enqueue(() => this.#updateEntry("provider", sourceId, entryName, undefined));
	}

	replaceProviderEntry(
		sourceId: string,
		entryName: string,
		entry: KiloProviderEntry,
	): Promise<KiloConfigMutationOutcome> {
		const snapshot = structuredClone(entry);
		return this.#enqueue(() => this.#replaceProviderEntry(sourceId, entryName, snapshot));
	}

	/** A user-authored rule for the same tool is left alone. */
	setPermissionEntry(
		sourceId: string,
		toolName: string,
		action: KiloPermissionAction,
	): Promise<KiloConfigMutationOutcome> {
		return this.#enqueue(() =>
			this.#updateEntry("permission", sourceId, toolName, action, {
				adoptExisting: (current) => current === action,
			}),
		);
	}

	/**
	 * Desktop's default for one scalar key (`compaction.threshold_percent`),
	 * written only while the key is absent. The sidecar records the value
	 * written: Desktop updates the key only while it still holds that value;
	 * once the person changes it, the key is theirs and its ownership dropped.
	 * Never removes the key, so a user-written value always wins.
	 */
	setDefault(
		sourceId: string,
		section: KiloDefaultSection,
		key: string,
		value: KiloScalarValue,
	): Promise<KiloConfigMutationOutcome> {
		return this.#enqueue(() => this.#setDefault(sourceId, section, key, value));
	}

	#enqueue<T>(operation: () => Promise<T>): Promise<T> {
		const result = this.#pending.then(operation, operation);
		this.#pending = result.then(
			() => undefined,
			() => undefined,
		);
		return result;
	}

	async #updateEntry(
		section: KiloConfigSection,
		sourceId: string,
		entryName: string,
		entry: KiloConfigEntry | KiloPermissionAction | undefined,
		options?: KiloEntryOptions,
	): Promise<KiloConfigMutationOutcome> {
		if (!sourceId.trim()) {
			return { kind: "skipped-error", reason: `${section} source id is empty` };
		}
		if (!entryName.trim()) {
			return { kind: "skipped-error", reason: `${section} entry name is empty` };
		}

		await mkdir(this.#configDirectory, { recursive: true });
		const filePath = path.join(this.#configDirectory, KILO_CONFIG_FILENAME);
		const sidecarPath = path.join(this.#configDirectory, OWNERSHIP_SIDECAR_FILENAME);
		const existing = await readExistingConfig(filePath);
		if (existing.kind === "unparseable") {
			this.#logger.warn(
				`Refusing to touch ${filePath}: ${existing.reason}. Fix the file or delete it.`,
			);
			return { kind: "skipped-error", reason: existing.reason };
		}

		const sidecarResult = await readSidecar(this.#configDirectory);
		if (sidecarResult.newer) return this.#skipNewerFormat(section, entryName);
		const sidecar = sidecarResult.sidecar;
		if (sidecarResult.requiresMigration) {
			await migrateSidecar(this.#configDirectory, sidecar);
		}
		const root = existing.kind === "ok" ? existing.config.root : undefined;
		const text = existing.kind === "ok" ? existing.config.text : "";
		const currentEntry = readEntry(root, section, entryName);
		const key = ownershipKey(section, entryName);
		const isOwnedByDesktop = sidecar.ownedEntryKeys.includes(key);
		const owner = sidecar.owners[key];
		const canAdopt =
			!isOwnedByDesktop &&
			currentEntry !== undefined &&
			options?.adoptExisting?.(currentEntry) === true;
		const ownsEntry = isOwnedByDesktop || canAdopt;

		if (isOwnedByDesktop && owner !== undefined && owner !== sourceId) {
			return { kind: "skipped", reason: "owned-by-other-source" };
		}

		if (entry === undefined) {
			if (currentEntry === undefined) {
				if (isOwnedByDesktop) {
					await writeSidecar(sidecarPath, removeOwnership(sidecar, key));
				}
				return { kind: "skipped", reason: "nothing-to-remove" };
			}
			if (!ownsEntry) {
				this.#logger.info(
					`Leaving ${section}["${entryName}"] alone: entry is not owned by Desktop.`,
				);
				return { kind: "skipped", reason: "entry-not-owned" };
			}
			const removed = tryApplyModification(text, section, entryName, undefined);
			if (!removed.ok) return { kind: "skipped-error", reason: removed.reason };
			await atomicWriteFile(filePath, removed.text, { encoding: "utf8" });
			await writeSidecar(sidecarPath, removeOwnership(sidecar, key));
			return { kind: "removed", reason: "explicit" };
		}

		if (currentEntry !== undefined && !ownsEntry) {
			this.#logger.info(`Leaving ${section}["${entryName}"] alone: entry is not owned by Desktop.`);
			return { kind: "skipped", reason: "entry-not-owned" };
		}
		if (isOwnedByDesktop && isEqual(currentEntry, entry)) {
			if (owner === undefined) {
				await writeSidecar(sidecarPath, assignOwnership(sidecar, key, sourceId));
			}
			return { kind: "skipped", reason: "up-to-date" };
		}

		const nextConfig = tryApplyModification(text, section, entryName, entry);
		if (!nextConfig.ok) return { kind: "skipped-error", reason: nextConfig.reason };
		await writeSidecar(sidecarPath, assignOwnership(sidecar, key, sourceId));
		await atomicWriteFile(filePath, nextConfig.text, { encoding: "utf8" });
		return {
			kind: "written",
			reason: existing.kind === "absent" ? "created" : "updated",
		};
	}

	/** This build could drop what a newer one added to the ownership file, so it leaves it be. */
	#skipNewerFormat(section: string, entryName: string): KiloConfigMutationOutcome {
		const reason = "a newer Kilo Desktop wrote the ownership file";
		this.#logger.warn(`Leaving ${section}["${entryName}"] alone: ${reason}.`);
		return { kind: "skipped-error", reason };
	}

	async #setDefault(
		sourceId: string,
		section: KiloDefaultSection,
		name: string,
		value: KiloScalarValue,
	): Promise<KiloConfigMutationOutcome> {
		if (!sourceId.trim()) return { kind: "skipped-error", reason: `${section} source id is empty` };
		if (!name.trim()) return { kind: "skipped-error", reason: `${section} key is empty` };

		await mkdir(this.#configDirectory, { recursive: true });
		const filePath = path.join(this.#configDirectory, KILO_CONFIG_FILENAME);
		const sidecarPath = path.join(this.#configDirectory, OWNERSHIP_SIDECAR_FILENAME);
		const existing = await readExistingConfig(filePath);
		if (existing.kind === "unparseable") {
			this.#logger.warn(
				`Refusing to touch ${filePath}: ${existing.reason}. Fix the file or delete it.`,
			);
			return { kind: "skipped-error", reason: existing.reason };
		}
		const sidecarResult = await readSidecar(this.#configDirectory);
		if (sidecarResult.newer) return this.#skipNewerFormat(section, name);
		const sidecar = sidecarResult.sidecar;
		if (sidecarResult.requiresMigration) await migrateSidecar(this.#configDirectory, sidecar);

		const root = existing.kind === "ok" ? existing.config.root : undefined;
		const text = existing.kind === "ok" ? existing.config.text : "";
		const current = readEntry(root, section, name);
		const key = ownershipKey(section, name);
		const owner = sidecar.owners[key];
		const isOwned = sidecar.ownedEntryKeys.includes(key);
		if (isOwned && owner !== undefined && owner !== sourceId) {
			return { kind: "skipped", reason: "owned-by-other-source" };
		}

		if (current !== undefined) {
			if (!isOwned || !desktopWrote(sidecar, key, current, value)) {
				if (isOwned) await writeSidecar(sidecarPath, removeOwnership(sidecar, key));
				this.#logger.info(`Leaving ${section}.${name} alone: the person set it.`);
				return { kind: "skipped", reason: "entry-not-owned" };
			}
			if (isEqual(current, value)) {
				const settled =
					isEqual(sidecar.defaults?.[key], value) &&
					sidecar.pending?.[key] === undefined &&
					owner !== undefined;
				if (!settled) {
					await writeSidecar(sidecarPath, assignDefault(sidecar, key, sourceId, value));
				}
				return { kind: "skipped", reason: "up-to-date" };
			}
		}

		const next = tryApplyModification(text, section, name, value);
		if (!next.ok) return { kind: "skipped-error", reason: next.reason };
		// Intent first, then the config, then the record: whichever write is
		// interrupted, the next run can tell Desktop's value from the person's.
		const intent = assignPending(sidecar, key, sourceId, value);
		await writeSidecar(sidecarPath, intent);
		await atomicWriteFile(filePath, next.text, { encoding: "utf8" });
		await writeSidecar(sidecarPath, assignDefault(intent, key, sourceId, value));
		return { kind: "written", reason: existing.kind === "absent" ? "created" : "updated" };
	}

	async #replaceProviderEntry(
		sourceId: string,
		entryName: string,
		entry: KiloProviderEntry,
	): Promise<KiloConfigMutationOutcome> {
		if (!sourceId.trim()) return { kind: "skipped-error", reason: "provider source id is empty" };
		if (!entryName.trim()) {
			return { kind: "skipped-error", reason: "provider entry name is empty" };
		}

		await mkdir(this.#configDirectory, { recursive: true });
		const filePath = path.join(this.#configDirectory, KILO_CONFIG_FILENAME);
		const sidecarPath = path.join(this.#configDirectory, OWNERSHIP_SIDECAR_FILENAME);
		const existing = await readExistingConfig(filePath);
		if (existing.kind === "unparseable") {
			return { kind: "skipped-error", reason: existing.reason };
		}

		const sidecarResult = await readSidecar(this.#configDirectory);
		if (sidecarResult.newer) return this.#skipNewerFormat("provider", entryName);
		let sidecar = sidecarResult.sidecar;
		if (sidecarResult.requiresMigration) await migrateSidecar(this.#configDirectory, sidecar);

		const root = existing.kind === "ok" ? existing.config.root : undefined;
		const originalText = existing.kind === "ok" ? existing.config.text : "";
		const currentEntry = readEntry(root, "provider", entryName);
		const legacyEntry = readEntry(root, "provider", OBSOLETE_LOCAL_PROVIDER_ENTRY_NAME);
		const key = ownershipKey("provider", entryName);
		const legacyKey = ownershipKey("provider", OBSOLETE_LOCAL_PROVIDER_ENTRY_NAME);
		const isOwned = sidecar.ownedEntryKeys.includes(key);
		const owner = sidecar.owners[key];

		if (isOwned && owner !== undefined && owner !== sourceId) {
			return { kind: "skipped", reason: "owned-by-other-source" };
		}
		if (currentEntry !== undefined && !isOwned) {
			return { kind: "skipped", reason: "entry-not-owned" };
		}

		if (isOwned && isEqual(currentEntry, entry) && legacyEntry === undefined) {
			if (owner === undefined)
				await writeSidecar(sidecarPath, assignOwnership(sidecar, key, sourceId));
			return { kind: "skipped", reason: "up-to-date" };
		}

		let nextText = originalText;
		const updated = tryApplyModification(nextText, "provider", entryName, entry);
		if (!updated.ok) return { kind: "skipped-error", reason: updated.reason };
		nextText = updated.text;
		sidecar = assignOwnership(sidecar, key, sourceId);
		if (legacyEntry !== undefined) {
			const removed = tryApplyModification(
				nextText,
				"provider",
				OBSOLETE_LOCAL_PROVIDER_ENTRY_NAME,
				undefined,
			);
			if (!removed.ok) return { kind: "skipped-error", reason: removed.reason };
			nextText = removed.text;
		}
		sidecar = removeOwnership(sidecar, legacyKey);

		await writeSidecar(sidecarPath, sidecar);
		await atomicWriteFile(filePath, nextText, { encoding: "utf8" });
		return {
			kind: "written",
			reason: existing.kind === "absent" ? "created" : "updated",
		};
	}
}

/**
 * Whether an owned key's config value is one Desktop wrote: the recorded
 * value, or a pending one whose write landed before recording it was
 * interrupted. Never the value requested now, so a person's edit that happens
 * to match a later default stays theirs. Only a sidecar an older build wrote
 * (ownership, no values) falls back to adopting the requested value.
 */
function desktopWrote(
	sidecar: Sidecar,
	key: string,
	current: unknown,
	requested: KiloScalarValue,
): boolean {
	const recorded = sidecar.defaults?.[key];
	const pending = sidecar.pending?.[key];
	if (recorded === undefined && pending === undefined) return isEqual(current, requested);
	return (
		(recorded !== undefined && isEqual(current, recorded)) ||
		(pending !== undefined && isEqual(current, pending))
	);
}

function assignOwnership(sidecar: Sidecar, key: string, sourceId: string): Sidecar {
	return {
		...sidecar,
		version: SIDECAR_SCHEMA_VERSION,
		ownedEntryKeys: Array.from(new Set([...sidecar.ownedEntryKeys, key])),
		owners: { ...sidecar.owners, [key]: sourceId },
	};
}

function withoutKey(
	record: Readonly<Record<string, KiloScalarValue>> | undefined,
	key: string,
): Record<string, KiloScalarValue> {
	const { [key]: _removed, ...rest } = record ?? {};
	return rest;
}

/** Owns `key` and records `value` as the one about to be written, before the config write. */
function assignPending(
	sidecar: Sidecar,
	key: string,
	sourceId: string,
	value: KiloScalarValue,
): Sidecar {
	return withRecord(assignOwnership(sidecar, key, sourceId), "pending", {
		...sidecar.pending,
		[key]: value,
	});
}

/** Owns `key` and records `value` as written, settling any pending write. */
function assignDefault(
	sidecar: Sidecar,
	key: string,
	sourceId: string,
	value: KiloScalarValue,
): Sidecar {
	return withRecord(
		withRecord(assignOwnership(sidecar, key, sourceId), "defaults", {
			...sidecar.defaults,
			[key]: value,
		}),
		"pending",
		withoutKey(sidecar.pending, key),
	);
}

function removeOwnership(sidecar: Sidecar, key: string): Sidecar {
	const owners = { ...sidecar.owners };
	delete owners[key];
	const unowned: Sidecar = {
		version: SIDECAR_SCHEMA_VERSION,
		ownedEntryKeys: sidecar.ownedEntryKeys.filter((entry) => entry !== key),
		owners,
	};
	return withRecord(
		withRecord(unowned, "defaults", withoutKey(sidecar.defaults, key)),
		"pending",
		withoutKey(sidecar.pending, key),
	);
}
