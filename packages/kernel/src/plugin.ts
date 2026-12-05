import type { AnyDomainObject } from "./domain-object";
import type { AnyExtensionPoint } from "./extension-point";
import type { ObjectTypeDefinition } from "./object-type";
import type { PluginSdk } from "./sdk";

/**
 * A plugin entry for one process. The kernel awaits `activate` (with a time
 * budget) and `deactivate`; everything registered through `sdk` is disposed
 * automatically on deactivation, so `deactivate` is rarely needed.
 *
 * Main-process entries may also provide `start` (async post-activation setup,
 * run non-blockingly after activation and `environmentReady` settle) and `stop`
 * (graceful shutdown, awaited in reverse plugin dependency order before
 * `deactivate`). Both are main-process hooks and are ignored in renderers.
 */
export interface PluginEntry {
	activate(sdk: PluginSdk): void | Promise<void>;
	deactivate?(): void | Promise<void>;
	start?(sdk: PluginSdk): void | Promise<void>;
	stop?(): void | Promise<void>;
}

export function definePlugin(entry: PluginEntry): PluginEntry {
	return entry;
}

/** Definitions from a plugin's contracts, available without activating it. */
export interface PluginDefinitions {
	readonly extensionPoints?: readonly AnyExtensionPoint[];
	readonly domainObjects?: readonly AnyDomainObject[];
	readonly objectTypes?: readonly ObjectTypeDefinition[];
}

export interface PluginRegistration {
	readonly manifest: unknown;
	readonly definitions?: PluginDefinitions;
	/** This process's entry; absent when the plugin has nothing to run here. */
	readonly entry?: PluginEntry;
	readonly source?: "bundled" | "external";
}
