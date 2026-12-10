import {
	USER_PLUGINS_CHANNEL,
	type KernelLogger,
	type PluginDefinitions,
	type PluginEntry,
	type PluginRegistration,
	type WindowUserPlugin,
} from "@kilo-desktop/kernel";

const defaultImport = (url: string): Promise<unknown> => import(/* @vite-ignore */ url);

/**
 * How long a window waits for one plugin's modules before registering it as
 * failed: the window boots only once every plugin settles, so one that never
 * does (a top-level `await`) would otherwise leave it blank.
 */
export const IMPORT_TIMEOUT_MS = 3_000;

/**
 * Registrations for the user plugins main loaded this launch: their
 * contracts and window entry, imported from the app origin (main serves the
 * bytes the user approved). A plugin whose modules fail to load here is still
 * registered, with an entry that rethrows the failure, so this window's kernel
 * marks it failed and records the issue (main never imports window code, so
 * only this window can tell); the rest still run. The same goes for a plugin
 * whose modules don't finish loading within {@link IMPORT_TIMEOUT_MS}.
 */
export async function userPluginRegistrations(options: {
	readonly request: (channel: string, payload: unknown) => Promise<unknown>;
	readonly logger: Pick<KernelLogger, "error">;
	readonly importModule?: (url: string) => Promise<unknown>;
	readonly importTimeoutMs?: number;
}): Promise<PluginRegistration[]> {
	const importModule = options.importModule ?? defaultImport;
	let plugins: unknown;
	try {
		plugins = await options.request(USER_PLUGINS_CHANNEL, null);
	} catch (error) {
		options.logger.error("Couldn't list user plugins", error);
		return [];
	}
	if (!Array.isArray(plugins)) return [];
	return Promise.all(
		(plugins as WindowUserPlugin[]).map(async (plugin) => {
			// Kept when only the window entry fails: main still runs the plugin, so this
			// window's discovery must still know what its contracts declare.
			let definitions: PluginDefinitions | undefined;
			const importModules = async (): Promise<PluginRegistration> => {
				if (plugin.contracts) definitions = definitionsOf(await importModule(plugin.contracts));
				const entry = plugin.web ? entryOf(await importModule(plugin.web)) : undefined;
				return {
					manifest: plugin.manifest,
					source: "user" as const,
					...(definitions ? { definitions } : {}),
					...(entry ? { entry } : {}),
				};
			};
			try {
				return await withTimeout(importModules(), options.importTimeoutMs ?? IMPORT_TIMEOUT_MS);
			} catch (error) {
				const id = (plugin.manifest as { id?: unknown } | null)?.id;
				options.logger.error(`User plugin "${String(id)}" failed to load in this window`, error);
				return {
					manifest: plugin.manifest,
					source: "user" as const,
					...(definitions ? { definitions } : {}),
					entry: failingEntry(error),
				};
			}
		}),
	);
}

/** Settles as `promise` does, or rejects once `ms` pass first. */
async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const timeout = new Promise<never>((_, reject) => {
		timer = setTimeout(
			() => reject(new Error(`Its code didn't finish loading within ${ms / 1000} seconds.`)),
			ms,
		);
	});
	try {
		return await Promise.race([promise, timeout]);
	} finally {
		clearTimeout(timer);
	}
}

function failingEntry(error: unknown): PluginEntry {
	return {
		register() {
			throw error;
		},
	};
}

function definitionsOf(module: unknown): PluginDefinitions {
	const exports = module as { definitions?: unknown; default?: unknown } | null;
	const definitions = exports?.definitions ?? exports?.default;
	if (definitions === undefined) return {};
	if (typeof definitions !== "object" || definitions === null) {
		throw new Error("Its contracts module must export `definitions`.");
	}
	checkDefinitionLists(definitions);
	return definitions as PluginDefinitions;
}

const DEFINITION_LISTS = ["extensionPoints", "domainObjects", "entities"] as const;

/** Each list the contracts export holds definitions with an id, so discovery can't trip over them. */
function checkDefinitionLists(definitions: object): void {
	for (const list of DEFINITION_LISTS) {
		const value = (definitions as Record<string, unknown>)[list];
		if (value === undefined) continue;
		const valid =
			Array.isArray(value) &&
			value.every(
				(item: unknown) =>
					typeof item === "object" &&
					item !== null &&
					typeof (item as { id?: unknown }).id === "string",
			);
		if (!valid) {
			throw new Error(
				`Its contracts' \`definitions.${list}\` must be a list of definitions, each with an id.`,
			);
		}
	}
}

function entryOf(module: unknown): PluginEntry {
	const entry = (module as { default?: unknown } | null)?.default;
	if (typeof (entry as PluginEntry | undefined)?.register !== "function") {
		throw new Error("Its web entry must default-export a plugin entry with `register`.");
	}
	return entry as PluginEntry;
}
