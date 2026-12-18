import { createHash, randomUUID } from "node:crypto";
import {
	lstat,
	mkdir,
	readdir,
	readFile,
	realpath,
	rename,
	rm,
	rmdir,
	stat,
	writeFile,
} from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { satisfies, validRange } from "semver";

import {
	KernelError,
	manifestSchema,
	type DomainObjectState,
	type UserPluginRecord,
	type UserPluginsState,
	type HostPermission,
	type KernelFlags,
	type KvStore,
	type PluginDefinitions,
	type PluginEntry,
	type PluginManifest,
	type PluginRegistration,
	type WindowUserPlugin,
} from "@kilo-desktop/kernel";
import type { UserPluginsHost } from "@kilo-desktop/kernel/main";

import { readPluginArchive } from "./user-plugin-archive.js";
import { pluginRelativePath } from "./plugin-relative-path.js";

/**
 * The user's plugins: trusted code they wrote or chose, loaded from
 * `<userData>/user-plugins/<folder>/` into the packaged app (not `plugins/`,
 * which holds every plugin's data).
 *
 * Trust model (decision 89 in docs/plugin-architecture.md): a user plugin
 * runs with the app's privileges — its main entry in Electron main, its web
 * entry in every window's realm — exactly like a bundled plugin. Nothing
 * sandboxes it, so what keeps a stranger's code out is consent:
 * - user plugins are off until the user turns them on;
 * - each plugin is approved in a native dialog (the host's UI, not a window
 *   a plugin could draw in) for the digest of its files, so any change to
 *   them — a rebuild, or something else writing there — asks again;
 * - main and windows run only the bytes that were hashed, held in memory:
 *   windows are served them from the app origin, and main's loader hooks
 *   (user-plugin-modules.ts) load a plugin's modules from them and refuse
 *   any other file — so nothing the digest skipped (`node_modules`, dot
 *   entries, symlinks) or wrote later can run under an approval.
 *
 * Everything applies from the next launch, as for turning bundled plugins on
 * or off: `load()` runs once before the kernels are created, and the rest of
 * the session only rescans and records approvals. A plugin is never
 * hot-swapped, so the main and window kernels always agree on the set.
 * Because launch waits on `load()`, each plugin's import is bounded by
 * {@link IMPORT_TIMEOUT_MS}: one that never settles (a top-level `await`) is
 * recorded as failed rather than leaving the app without a window.
 *
 * The host never deletes a plugin's folder: replacing one on import moves it
 * to the OS trash whole, since it may hold the author's sources or `.git`.
 *
 * Validation here is what the host decides (where plugins live, which engine
 * and permissions it allows, ids it reserves); the kernel's discovery still
 * validates contracts and contributions like any plugin's.
 */

export interface UserPluginsSettings extends Record<string, unknown> {
	enabled: boolean;
	/** Plugin id → digest of the files the user approved. */
	approvals: Record<string, string>;
	/**
	 * The `user-plugins` flag's last known value. Plugins load before the flag
	 * source answers, so launch decides from this; a change applies next launch.
	 */
	featureAvailable: boolean;
}

export interface ApprovalRequest {
	readonly id: string;
	readonly displayName: string;
	readonly version: string;
	readonly description?: string;
	/** Absolute path of its folder. */
	readonly folder: string;
	readonly hash: string;
}

export interface ReplaceRequest {
	readonly id: string;
	readonly displayName: string;
	/** The imported plugin's version. */
	readonly version: string;
	/** The installed plugin's version. */
	readonly installedVersion?: string;
	/** Absolute path of the folder that would move to the trash. */
	readonly folder: string;
}

export interface UserPluginsOptions {
	readonly directory: string;
	readonly store: KvStore<UserPluginsSettings>;
	/** Bundled plugin ids, which a user plugin may not take. */
	readonly reservedIds: ReadonlySet<string>;
	/** The kernel's plugin API version, checked against `engines["kilo-desktop"]`. */
	readonly apiVersion: string;
	/**
	 * The `user-plugins` flag's value when it is already known at launch (see
	 * {@link userPluginsFlagAtLaunch}); it decides ahead of the remembered value.
	 */
	readonly featureAtLaunch?: boolean;
	/** Asks the user, in the host's own UI, for a plugin archive (.zip) to import; undefined when they cancel. */
	chooseArchive(): Promise<string | undefined>;
	/** Asks the user, in the host's own UI, whether an import may replace an installed plugin. */
	confirmReplace(request: ReplaceRequest): Promise<boolean>;
	/** Asks the user, in the host's own UI, whether this plugin may run. */
	confirmApproval(request: ApprovalRequest): Promise<boolean>;
	/** Moves a file or folder to the OS trash (Electron's `shell.trashItem`); rejects when it can't. */
	trashItem(item: string): Promise<void>;
	readonly logger: {
		warn(message: string, ...details: unknown[]): void;
		error(message: string, ...details: unknown[]): void;
	};
	/**
	 * Runs before a plugin's modules are imported from `root`: main then loads
	 * them only from `files`, the approved bytes (user-plugin-modules.ts).
	 * May return a disposer invoked if importing fails or times out.
	 */
	readonly beforeImport?: (
		root: string,
		files: ReadonlyMap<string, Uint8Array>,
	) => (() => void) | void;
	/** Loads an ES module by URL; tests inject it. */
	readonly importModule?: (url: string) => Promise<unknown>;
	/** How long one plugin's modules may take to import; defaults to {@link IMPORT_TIMEOUT_MS}. */
	readonly importTimeoutMs?: number;
}

/**
 * How long launch waits for one plugin's modules to import before recording
 * it as failed. Imports come from in-memory bytes and should take
 * milliseconds; slow setup belongs in the entry's `start`. Plugins import one
 * after another before any window opens, so each second here can delay launch
 * once per plugin.
 */
export const IMPORT_TIMEOUT_MS = 3_000;

/**
 * The feature flag that gates user plugins as a whole. kilo.shell declares it
 * (and gates Settings → Plugins on it); the host only reads its value.
 */
export const USER_PLUGINS_FLAG = "user-plugins";

/**
 * The `user-plugins` flag's value if it can be known before plugins load:
 * the build's override, or — with no flag source configured — its declared
 * default, which is all it will ever resolve to. Undefined when only the flag
 * source can say, so launch falls back to the value it last reported.
 */
export function userPluginsFlagAtLaunch(input: {
	readonly override: unknown;
	readonly flagSourceConfigured: boolean;
	readonly declaredDefault: boolean;
}): boolean | undefined {
	if (typeof input.override === "boolean") return input.override;
	return input.flagSourceConfigured ? undefined : input.declaredDefault;
}

/** Path prefix on the app origin under which loaded plugins' files are served. */
export const USER_PLUGINS_PATH = "/user-plugins/";

const RESERVED_PUBLISHER = "kilo";
const MANIFEST_FILE = "plugin.json";
const MAX_FILES = 2_000;
const MAX_BYTES = 50 * 1024 * 1024;
const MAX_DEPTH = 12;
const NODE_MODULES_HINT =
	"Its node_modules folder isn't loaded. Bundle its dependencies into its JavaScript.";
/** What main and windows can import as-is: built ES modules, not TypeScript or JSX source. */
const MODULE_EXTENSIONS = new Set([".js", ".mjs"]);
/**
 * Host permissions a user plugin's manifest may declare; the rest govern the
 * app itself or other plugins. This is a manifest check, not a boundary: a
 * user plugin's main code has full Node, and its web code shares the
 * window's realm and `@kilo-desktop/kernel/web` (so it can reach the kernel
 * sdk and other plugins' sdks). It keeps a plugin from *asking* for app-level
 * access through the kernel; consent is what keeps untrusted code out.
 */
const ALLOWED_HOST_PERMISSIONS: ReadonlySet<HostPermission> = new Set([
	"windows",
	"dialogs",
	"clipboard",
	"os",
	"notifications",
]);

interface ScannedPlugin {
	readonly folder: string;
	readonly root: string;
	readonly manifest?: PluginManifest;
	readonly hash?: string;
	readonly files?: ReadonlyMap<string, Uint8Array>;
	readonly error?: string;
	readonly hint?: string;
}

interface LoadedPlugin {
	readonly scanned: ScannedPlugin & {
		readonly manifest: PluginManifest;
		readonly hash: string;
		readonly files: ReadonlyMap<string, Uint8Array>;
	};
	readonly definitions: PluginDefinitions;
	readonly entry?: PluginEntry;
}

const defaultImport = (url: string): Promise<unknown> => import(/* @vite-ignore */ url);

/**
 * A loaded plugin file's path on the app origin. Each segment is encoded, so
 * file names with `#`, `?` or `%` stay part of the path; {@link UserPlugins.file}
 * decodes them back.
 */
export function userPluginUrl(pluginId: string, entryPath: string, hash: string): string {
	const relative = pluginRelativePath(entryPath) ?? entryPath;
	const encoded = relative.split("/").map(encodeURIComponent).join("/");
	return `${USER_PLUGINS_PATH}${encodeURIComponent(pluginId)}/${hash.slice(0, 12)}/${encoded}`;
}

export class UserPlugins implements UserPluginsHost {
	readonly #options: UserPluginsOptions;
	readonly #listeners = new Set<() => void>();
	#scanned: readonly ScannedPlugin[] = [];
	#loaded = new Map<string, LoadedPlugin>();
	#available: boolean;
	#persistedAvailable: boolean;
	#enabledFlag: boolean;
	#approvalsMap: Readonly<Record<string, string>>;
	/** Plugin id → why its files (by digest) failed to load this launch. */
	#failures = new Map<string, { readonly hash: string; readonly message: string }>();

	constructor(options: UserPluginsOptions) {
		this.#options = options;
		const persisted = options.store.snapshot();
		this.#persistedAvailable = persisted.featureAvailable === true;
		this.#available = options.featureAtLaunch ?? this.#persistedAvailable;
		this.#enabledFlag = persisted.enabled === true;
		this.#approvalsMap = readApprovals(persisted.approvals);
	}

	/**
	 * Records the `user-plugins` flag's value. While it is off nothing loads,
	 * nothing is scanned and `state()` is null; like every change here, it
	 * applies to loading from the next launch.
	 */
	setFeatureAvailable(available: boolean): void {
		if (this.#persistedAvailable !== available) {
			this.#persistedAvailable = available;
			this.#options.store.set({ featureAvailable: available });
		}
		if (this.#available === available) return;
		this.#available = available;
		this.#notify();
		if (available) {
			if (this.#enabled()) {
				this.refresh().catch((error: unknown) =>
					this.#options.logger.error("Couldn't scan the user plugins directory", error),
				);
			} else {
				mkdir(this.#options.directory, { recursive: true }).catch((error: unknown) =>
					this.#options.logger.warn("Couldn't create the user plugins directory", error),
				);
			}
		}
	}

	onFlags(state: DomainObjectState<typeof KernelFlags>): void {
		this.setFeatureAvailable(state.flags[USER_PLUGINS_FLAG]?.value === true);
	}

	/** At launch, before the kernels exist: scans and imports approved plugins, when user plugins are on. */
	async load(): Promise<void> {
		if (!this.#available) return;
		// Always there, so Settings can reveal it before user plugins are turned on.
		await mkdir(this.#options.directory, { recursive: true }).catch((error: unknown) =>
			this.#options.logger.warn("Couldn't create the user plugins directory", error),
		);
		if (!this.#enabled()) return;
		try {
			await this.#scan();
		} catch (error) {
			this.#options.logger.error("Couldn't read the user plugins directory", error);
			return;
		}
		// Sequential, in folder order, so a plugin's import never races another's, and
		// only one plugin's bytes are read at a time; only loaded plugins keep theirs.
		for (const [index, listed] of this.#scanned.entries()) {
			if (listed.error || !this.#isApproved(listed)) continue;
			// Read again, keeping its bytes this time: it loads only if they are still the approved files.
			// react-doctor-disable-next-line react-doctor/async-await-in-loop
			const scanned = await this.#readForLoading(listed);
			const { files: _files, ...withoutFiles } = scanned;
			this.#scanned = this.#scanned.map((plugin, at) => (at === index ? withoutFiles : plugin));
			if (!isReady(scanned) || !this.#isApproved(scanned)) continue;
			try {
				// react-doctor-disable-next-line react-doctor/async-await-in-loop
				this.#loaded.set(scanned.manifest.id, await this.#import(scanned));
			} catch (error) {
				const message = error instanceof Error ? error.message : String(error);
				this.#failures.set(scanned.manifest.id, { hash: scanned.hash, message });
				this.#options.logger.error(`User plugin "${scanned.manifest.id}" failed to load`, error);
			}
		}
	}

	async #readForLoading(listed: ScannedPlugin): Promise<ScannedPlugin> {
		try {
			return await scanPlugin(listed.folder, listed.root, this.#options, true);
		} catch (error) {
			return { ...listed, error: `Couldn't read it: ${errorText(error)}` };
		}
	}

	registrations(): PluginRegistration[] {
		return [...this.#loaded.values()].map(({ scanned, definitions, entry }) => ({
			manifest: scanned.manifest,
			definitions,
			source: "user" as const,
			...(entry ? { entry } : {}),
		}));
	}

	/** Loaded plugins with a window entry: the only user plugins a window may call main as. */
	webPluginIds(): string[] {
		return [...this.#loaded.values()]
			.filter(({ scanned }) => scanned.manifest.web !== undefined)
			.map(({ scanned }) => scanned.manifest.id);
	}

	/** Every loaded plugin, since a window's discovery must know them all, even main-only ones. */
	windowPlugins(): WindowUserPlugin[] {
		return [...this.#loaded.values()].map(({ scanned: { manifest, hash } }) => ({
			manifest,
			...(manifest.contracts
				? { contracts: userPluginUrl(manifest.id, manifest.contracts, hash) }
				: {}),
			...(manifest.web ? { web: userPluginUrl(manifest.id, manifest.web, hash) } : {}),
		}));
	}

	/** A loaded plugin's file for a request path under {@link USER_PLUGINS_PATH}, as approved. */
	file(pathname: string): { readonly body: Uint8Array; readonly filePath: string } | undefined {
		if (!pathname.startsWith(USER_PLUGINS_PATH)) return undefined;
		// Split before decoding, so an encoded `/` can't join two segments.
		const segments: string[] = [];
		for (const segment of pathname.slice(USER_PLUGINS_PATH.length).split("/")) {
			let decoded: string;
			try {
				decoded = decodeURIComponent(segment);
			} catch {
				return undefined;
			}
			if (decoded.includes("/")) return undefined;
			segments.push(decoded);
		}
		const [pluginId, version, ...fileSegments] = segments;
		if (pluginId === undefined || version === undefined || fileSegments.length === 0) {
			return undefined;
		}
		const loaded = this.#loaded.get(pluginId);
		if (!loaded || loaded.scanned.hash.slice(0, 12) !== version) return undefined;
		const relative = fileSegments.join("/");
		// Keys are normalised relative paths, so `..` or a leading `/` never match one.
		const body = loaded.scanned.files.get(relative);
		return body ? { body, filePath: relative } : undefined;
	}

	state(): UserPluginsState | null {
		if (!this.#available) return null;
		const records = this.#scanned.map((scanned) => this.#record(scanned));
		const loadable = new Map(
			this.#enabled()
				? records
						// Files that failed this launch would fail again, so they don't call for a restart.
						.filter(
							(
								record,
							): record is UserPluginRecord & {
								readonly id: string;
								readonly hash: string;
							} =>
								record.status === "ready" &&
								record.approved &&
								record.id !== undefined &&
								record.hash !== undefined,
						)
						.map((record) => [record.id, record.hash] as const)
				: [],
		);
		return {
			enabled: this.#enabled(),
			directory: this.#options.directory,
			plugins: records,
			restartNeeded:
				this.#loaded.size !== loadable.size ||
				[...this.#loaded].some(([id, plugin]) => loadable.get(id) !== plugin.scanned.hash),
		};
	}

	onChange(listener: () => void): () => void {
		this.#listeners.add(listener);
		return () => this.#listeners.delete(listener);
	}

	setEnabled(enabled: boolean): void {
		this.#requireAvailable();
		this.#enabledFlag = enabled;
		this.#options.store.set({ enabled });
		this.#notify();
		// Lists what is already there.
		if (enabled) {
			this.refresh().catch((error: unknown) =>
				this.#options.logger.error("Couldn't scan the user plugins directory", error),
			);
		}
	}

	async approve(pluginId: string, hash: string): Promise<boolean> {
		this.#requireAvailable();
		const scanned = this.#scanned.find(
			(candidate) => candidate.manifest?.id === pluginId && !candidate.error,
		);
		if (!scanned?.manifest || !scanned.hash) {
			throw new KernelError("NOT_FOUND", `No user plugin "${pluginId}" can be approved.`);
		}
		if (scanned.hash !== hash) {
			throw new KernelError("CONFLICT", "The plugin's files changed. Refresh and review it again.");
		}
		const approved = await this.#options.confirmApproval({
			id: pluginId,
			displayName: scanned.manifest.displayName,
			version: scanned.manifest.version,
			...(scanned.manifest.description ? { description: scanned.manifest.description } : {}),
			folder: scanned.root,
			hash,
		});
		if (!approved) return false;
		const nextApprovals = { ...this.#approvals(), [pluginId]: hash };
		this.#approvalsMap = nextApprovals;
		this.#options.store.set({ approvals: nextApprovals });
		this.#notify();
		return true;
	}

	revoke(pluginId: string): void {
		this.#requireAvailable();
		const { [pluginId]: _revoked, ...rest } = this.#approvals();
		this.#approvalsMap = rest;
		this.#options.store.set({ approvals: rest });
		this.#notify();
	}

	/**
	 * Imports a plugin from a zip the user picks. The archive is read in
	 * memory, written to a staging folder (a dot folder, so scans ignore it)
	 * and validated like any plugin before it is moved in: into the folder of
	 * the installed plugin with the same id (after the user confirms
	 * replacing it), or a folder named after its id. It is never enabled:
	 * new files always need the user's approval.
	 */
	async importArchive(): Promise<{
		readonly imported: boolean;
		readonly pluginId?: string;
		readonly displayName?: string;
	}> {
		this.#requireAvailable();
		const file = await this.#options.chooseArchive();
		if (file === undefined) return { imported: false };
		if ((await stat(file)).size > MAX_BYTES) {
			throw new KernelError("VALIDATION", "The archive is too large for a user plugin.");
		}
		const files = await readPluginArchive(await readFile(file), {
			maxFiles: MAX_FILES,
			maxBytes: MAX_BYTES,
		});

		const { directory } = this.#options;
		await mkdir(directory, { recursive: true });
		const staging = path.join(directory, `.import-${randomUUID()}`);
		try {
			for (const [relative, content] of files) {
				const target = path.join(staging, relative);
				// One file at a time: plugins are small, and ordering keeps parents created first.
				// react-doctor-disable-next-line react-doctor/async-await-in-loop
				await mkdir(path.dirname(target), { recursive: true });
				// react-doctor-disable-next-line react-doctor/async-await-in-loop
				await writeFile(target, content);
			}
			const imported = await scanPlugin(
				path.basename(staging),
				await realpath(staging),
				this.#options,
				false,
			);
			if (imported.error || !imported.manifest) {
				throw new KernelError("VALIDATION", imported.error ?? "The plugin is invalid.");
			}
			const { manifest } = imported;

			const installed = await findInstalledFolder(directory, manifest.id);
			const folder = installed?.folder ?? manifest.id;
			const target = path.join(directory, folder);
			// Use lstat so a broken symlink at `target` still goes through the replace branch.
			const occupant = await lstat(target).catch(() => undefined);
			// Replacing deletes the occupant, so only do it for this plugin's own folder — or a
			// symlink, where only the link goes. Anything else at the id's name (another plugin,
			// a half-edited manifest, a stray file) may be someone's work.
			if (occupant && !installed && !occupant.isSymbolicLink()) {
				throw new KernelError(
					"CONFLICT",
					`The folder "${folder}" in the user plugins folder isn't the "${manifest.id}" plugin. Move or rename it, then import again.`,
				);
			}
			if (occupant) {
				const replace = await this.#options.confirmReplace({
					id: manifest.id,
					displayName: manifest.displayName,
					version: manifest.version,
					...(installed?.version ? { installedVersion: installed.version } : {}),
					folder: target,
				});
				if (!replace) return { imported: false };
				await this.#replace(staging, target, folder);
			} else {
				await rename(staging, target);
			}
			// Clear any prior approval for this id so re-importing a previously approved archive still requires confirmation.
			if (Object.hasOwn(this.#approvalsMap, manifest.id)) {
				const { [manifest.id]: _cleared, ...rest } = this.#approvalsMap;
				this.#approvalsMap = rest;
				this.#options.store.set({ approvals: rest });
			}
			return { imported: true, pluginId: manifest.id, displayName: manifest.displayName };
		} finally {
			// Cleaning up and rescanning never fail the import: by now the plugin is installed
			// or nothing changed. A leftover staging folder is a dot folder, which scans ignore.
			await rm(staging, { recursive: true, force: true }).catch((error: unknown) =>
				this.#options.logger.warn(`Couldn't remove the import's staging folder ${staging}`, error),
			);
			// Rescans whatever happened, so the list matches the folder.
			await this.refresh().catch((error: unknown) =>
				this.#options.logger.error("Couldn't rescan the user plugins directory", error),
			);
		}
	}

	/**
	 * Puts an imported plugin (`staging`) in place of the installed one at
	 * `target`, all or nothing. The installed folder is moved aside under its
	 * own name, the new one moved in, and only then the old one moved to the OS
	 * trash, whole, so anything the archive lacks can be restored from there.
	 * If any step fails, the installed folder goes back and the new files go
	 * back to `staging` (which the caller removes). Trashing a link moves the
	 * link, never what it points to.
	 */
	async #replace(staging: string, target: string, folder: string): Promise<void> {
		const holding = path.join(this.#options.directory, `.replacing-${randomUUID()}`);
		const held = path.join(holding, folder);
		await mkdir(holding);
		try {
			await rename(target, held);
			try {
				await rename(staging, target);
			} catch (error) {
				await this.#restore(held, target);
				throw error;
			}
			try {
				await this.#options.trashItem(held);
			} catch (error) {
				await rename(target, staging);
				await this.#restore(held, target);
				throw new KernelError(
					"BUSINESS",
					`Couldn't move "${folder}" to the Trash, so the plugin wasn't replaced: ${errorText(error)}`,
				);
			}
		} finally {
			// Empty unless restoring failed. Never removed recursively: it may hold the user's folder.
			await rmdir(holding).catch(() => {});
		}
	}

	async #restore(held: string, target: string): Promise<void> {
		try {
			await rename(held, target);
		} catch (error) {
			this.#options.logger.error(`Couldn't restore the replaced plugin; it is at ${held}`, error);
			throw error;
		}
	}

	async refresh(): Promise<void> {
		this.#requireAvailable();
		await mkdir(this.#options.directory, { recursive: true });
		await this.#scan();
		this.#notify();
	}

	#requireAvailable(): void {
		if (!this.#available) {
			throw new KernelError("UNAVAILABLE", "User plugins are not available.");
		}
	}

	#enabled(): boolean {
		return this.#enabledFlag;
	}

	#approvals(): Readonly<Record<string, string>> {
		return this.#approvalsMap;
	}

	#isApproved(scanned: ScannedPlugin): boolean {
		return (
			scanned.manifest !== undefined &&
			scanned.hash !== undefined &&
			this.#approvals()[scanned.manifest.id] === scanned.hash
		);
	}

	#record(scanned: ScannedPlugin): UserPluginRecord {
		const { manifest } = scanned;
		// A failure belongs to the files that failed: a rebuilt plugin is judged afresh.
		const failed = manifest ? this.#failures.get(manifest.id) : undefined;
		const failure = failed && failed.hash === scanned.hash ? failed.message : undefined;
		const message = scanned.error ?? failure;
		return {
			folder: scanned.folder,
			...(manifest
				? {
						id: manifest.id,
						displayName: manifest.displayName,
						version: manifest.version,
						...(manifest.description ? { description: manifest.description } : {}),
					}
				: {}),
			...(scanned.hash ? { hash: scanned.hash } : {}),
			status: scanned.error ? "invalid" : failure ? "failed" : "ready",
			...(message ? { message } : {}),
			...(scanned.hint ? { hint: scanned.hint } : {}),
			approved: !scanned.error && this.#isApproved(scanned),
			loaded: manifest !== undefined && this.#loaded.has(manifest.id),
		};
	}

	/** Lists every plugin with its digest, without keeping file bytes; throws if the folder can't be read. */
	async #scan(): Promise<void> {
		const scanned = await scanDirectory(this.#options);
		this.#scanned = rejectDuplicateIds(scanned);
	}

	async #import(scanned: LoadedPlugin["scanned"]): Promise<LoadedPlugin> {
		const importModule = this.#options.importModule ?? defaultImport;
		const urlOf = (entryPath: string) => {
			const normalized = pluginRelativePath(entryPath);
			if (!normalized) {
				throw new Error(`Entry "${entryPath}" is outside the plugin's folder.`);
			}
			return `${pathToFileURL(path.resolve(scanned.root, ...normalized.split("/"))).href}?v=${scanned.hash.slice(0, 12)}`;
		};
		const { manifest } = scanned;
		const needsMainModules = manifest.contracts !== undefined || manifest.main !== undefined;
		const unregister = needsMainModules
			? this.#options.beforeImport?.(scanned.root, scanned.files)
			: undefined;
		const importModules = async (): Promise<LoadedPlugin> => {
			const definitions = manifest.contracts
				? definitionsOf(await importModule(urlOf(manifest.contracts)))
				: {};
			const entry = manifest.main ? entryOf(await importModule(urlOf(manifest.main))) : undefined;
			return { scanned, definitions, ...(entry ? { entry } : {}) };
		};
		try {
			// An import can't be cancelled: a plugin that times out may still finish in
			// the background, but it is never registered, and its modules stay served
			// only from the approved bytes (the disposer revokes them, see beforeImport).
			return await withTimeout(importModules(), this.#options.importTimeoutMs ?? IMPORT_TIMEOUT_MS);
		} catch (error) {
			unregister?.();
			throw error;
		}
	}

	#notify(): void {
		for (const listener of [...this.#listeners]) listener();
	}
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

const PROMPT_NAME_LENGTH = 60;
/**
 * Characters that would let manifest text reshape a native dialog: C0/C1
 * controls (newlines included), Unicode line and paragraph separators,
 * bidirectional overrides and isolates, and zero-width characters.
 */
// oxlint-disable no-control-regex -- matching control characters is the point
const PROMPT_UNSAFE =
	/[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/gu;
// oxlint-enable no-control-regex

/** Manifest or path text made safe to show on one line of a native dialog. */
function promptText(text: string, maxLength = Number.POSITIVE_INFINITY): string {
	const flat = text.replace(PROMPT_UNSAFE, " ").replace(/\s+/gu, " ").trim();
	const characters = [...flat];
	return characters.length > maxLength
		? `${characters
				.slice(0, maxLength - 1)
				.join("")
				.trimEnd()}\u2026`
		: flat;
}

/** A plugin's display name for a dialog title, falling back to its id when nothing printable is left. */
function promptName(request: { readonly id: string; readonly displayName: string }): string {
	return promptText(request.displayName, PROMPT_NAME_LENGTH) || promptText(request.id);
}

/**
 * The approval dialog's text. The display name is the plugin's own and could
 * copy a trusted plugin's, so the dialog also shows what identifies these
 * files: the id, version, folder and the digest the approval is pinned to.
 */
export function approvalPrompt(request: ApprovalRequest): {
	readonly message: string;
	readonly detail: string;
} {
	return {
		message: `Enable \u201c${promptName(request)}\u201d?`,
		detail: [
			[
				`ID: ${promptText(request.id)}`,
				`Version: ${promptText(request.version)}`,
				`Folder: ${promptText(request.folder)}`,
				`Files (SHA-256): ${request.hash}`,
			].join("\n"),
			"It will have the same access to your files, network and accounts as Kilo Desktop.",
			"ONLY ENABLE PLUGINS YOU WROTE OR TRUST.",
		].join("\n\n"),
	};
}

/** The replace dialog's text: which folder moves to the trash, and that all of it goes. */
export function replacePrompt(request: ReplaceRequest): {
	readonly message: string;
	readonly detail: string;
} {
	const folder = promptText(request.folder);
	const installed = request.installedVersion
		? `Version ${promptText(request.installedVersion)} is installed in ${folder}.`
		: `${folder} is in the way.`;
	return {
		message: `Replace \u201c${promptName(request)}\u201d?`,
		detail: [
			installed,
			`That folder, and everything in it the archive doesn't include (sources, .git), will be moved to the Trash and replaced with version ${promptText(request.version)}.`,
			"You'll need to enable the plugin again.",
		].join("\n\n"),
	};
}

function isReady(scanned: ScannedPlugin): scanned is LoadedPlugin["scanned"] {
	return !scanned.error && !!scanned.manifest && !!scanned.hash && !!scanned.files;
}

function readApprovals(approvals: unknown): Record<string, string> {
	return approvals && typeof approvals === "object"
		? { ...(approvals as Record<string, string>) }
		: {};
}

/**
 * Finds an already-installed folder with `pluginId` by inspecting only each
 * folder's `plugin.json`, avoiding a full directory hash scan before replacing.
 */
async function findInstalledFolder(
	directory: string,
	pluginId: string,
): Promise<{ readonly folder: string; readonly version?: string } | undefined> {
	let entries: string[];
	try {
		entries = await readdir(directory);
	} catch {
		return undefined;
	}
	for (const folder of entries.filter((name) => !name.startsWith(".")).sort()) {
		try {
			const manifestPath = path.join(directory, folder, MANIFEST_FILE);
			// react-doctor-disable-next-line react-doctor/async-await-in-loop
			const raw = await readFile(manifestPath, "utf8");
			const json = JSON.parse(raw) as { id?: unknown; version?: unknown };
			if (json && typeof json === "object" && json.id === pluginId) {
				return {
					folder,
					...(typeof json.version === "string" ? { version: json.version } : {}),
				};
			}
		} catch {
			// Skip unreadable or non-plugin entries.
		}
	}
	return undefined;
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
		throw new Error("Its main entry must default-export a plugin entry with `register`.");
	}
	return entry as PluginEntry;
}

function rejectDuplicateIds(scanned: readonly ScannedPlugin[]): ScannedPlugin[] {
	const folders = new Map<string, string[]>();
	for (const plugin of scanned) {
		if (plugin.error || !plugin.manifest) continue;
		folders.set(plugin.manifest.id, [...(folders.get(plugin.manifest.id) ?? []), plugin.folder]);
	}
	return scanned.map((plugin) => {
		const sharing = plugin.manifest && !plugin.error ? folders.get(plugin.manifest.id) : undefined;
		if (!sharing || sharing.length < 2) return plugin;
		const others = sharing.filter((folder) => folder !== plugin.folder).join(", ");
		return { ...plugin, error: `Another user plugin (${others}) has the same id.` };
	});
}

/**
 * Every plugin folder, scanned. A missing folder is empty; any other read
 * failure throws, so a briefly locked or unreadable folder isn't mistaken for
 * one without plugins.
 */
async function scanDirectory(
	options: Pick<UserPluginsOptions, "directory" | "reservedIds" | "apiVersion">,
): Promise<ScannedPlugin[]> {
	let entries: string[];
	try {
		entries = await readdir(options.directory);
	} catch (error) {
		if ((error as NodeJS.ErrnoException | null)?.code === "ENOENT") return [];
		throw new KernelError("BUSINESS", `Couldn't read the user plugins folder: ${errorText(error)}`);
	}
	const folders = entries.filter((name) => !name.startsWith(".")).sort();
	const scanned = await Promise.all(
		folders.map(async (folder): Promise<ScannedPlugin | undefined> => {
			const location = path.join(options.directory, folder);
			try {
				if (!(await stat(location)).isDirectory()) return undefined;
				return await scanPlugin(folder, await realpath(location), options, false);
			} catch (error) {
				return { folder, root: location, error: `Couldn't read it: ${errorText(error)}` };
			}
		}),
	);
	return scanned.filter((plugin): plugin is ScannedPlugin => plugin !== undefined);
}

async function scanPlugin(
	folder: string,
	root: string,
	options: Pick<UserPluginsOptions, "reservedIds" | "apiVersion">,
	retainFiles: boolean,
): Promise<ScannedPlugin> {
	const invalid = (error: string, manifest?: PluginManifest): ScannedPlugin => ({
		folder,
		root,
		...(manifest ? { manifest } : {}),
		error,
	});

	const scan = await collectFiles(root, retainFiles);
	if (typeof scan === "string") return invalid(scan);
	if (!scan.manifestBytes) {
		return invalid(`No ${MANIFEST_FILE} in this folder.`);
	}
	const raw = new TextDecoder().decode(scan.manifestBytes);
	let json: unknown;
	try {
		json = JSON.parse(raw);
	} catch (error) {
		return invalid(`Invalid ${MANIFEST_FILE}: ${errorText(error)}`);
	}
	const parsed = manifestSchema.safeParse(json);
	if (!parsed.success) {
		return invalid(
			`Invalid ${MANIFEST_FILE}: ${parsed.error.issues
				.map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
				.join("; ")}`,
		);
	}
	const manifest = parsed.data;
	const problem = manifestProblem(manifest, options);
	if (problem) return invalid(problem, manifest);

	const source = [manifest.contracts, manifest.main, manifest.web].find(
		(entry) => entry !== undefined && !MODULE_EXTENSIONS.has(path.extname(entry).toLowerCase()),
	);
	if (source !== undefined) {
		return invalid(
			`Entry "${source}" isn't JavaScript. Build the plugin to ES modules (.js) and point plugin.json at them.`,
			manifest,
		);
	}

	const missing = [manifest.contracts, manifest.main, manifest.web].find(
		(entry) => entry !== undefined && !scan.hashes.has(pluginRelativePath(entry) ?? ""),
	);
	if (missing !== undefined) {
		return invalid(
			pluginRelativePath(missing) === undefined
				? `Entry "${missing}" is outside the plugin's folder.`
				: `Entry "${missing}" doesn't exist (build the plugin first?).`,
			manifest,
		);
	}
	return {
		folder,
		root,
		manifest,
		hash: digest(scan.hashes),
		...(scan.files ? { files: scan.files } : {}),
		...(scan.hasNodeModules ? { hint: NODE_MODULES_HINT } : {}),
	};
}

function manifestProblem(
	manifest: PluginManifest,
	options: Pick<UserPluginsOptions, "reservedIds" | "apiVersion">,
): string | undefined {
	if (manifest.id.split(".")[0] === RESERVED_PUBLISHER || options.reservedIds.has(manifest.id)) {
		return `The id "${manifest.id}" is reserved for plugins that ship with the app.`;
	}
	const range = manifest.engines?.["kilo-desktop"];
	if (range === undefined) {
		return 'Its manifest must name the plugin API versions it supports in engines["kilo-desktop"] (e.g. "^1.0").';
	}
	if (validRange(range) === null || !satisfies(options.apiVersion, range)) {
		return `Needs plugin API ${range}; this app offers ${options.apiVersion}.`;
	}
	if (manifest.main === undefined && manifest.web === undefined) {
		return "Declares neither a main nor a web entry.";
	}
	const { permissions } = manifest;
	if (permissions?.protocols?.length || permissions?.embeddedHosts?.length) {
		return "User plugins can't register URL schemes or embedded hosts.";
	}
	const withheld = (permissions?.host ?? []).filter(
		(permission) => !ALLOWED_HOST_PERMISSIONS.has(permission),
	);
	if (withheld.length > 0) {
		return `User plugins can't hold the ${withheld.join(", ")} permission${withheld.length > 1 ? "s" : ""}.`;
	}
	return undefined;
}

interface CollectedFiles {
	readonly hashes: Map<string, string>;
	readonly files?: Map<string, Uint8Array>;
	readonly manifestBytes?: Uint8Array;
	readonly hasNodeModules: boolean;
}

/**
 * Every file of a plugin by normalised relative path, skipping dot entries
 * (`.git`, `.DS_Store`) and `node_modules`: a plugin ships bundled code, and
 * what isn't collected is neither approved nor loadable. Notes whether it
 * skipped a `node_modules`, so Settings can say to bundle instead.
 */
async function collectFiles(root: string, retainFiles: boolean): Promise<CollectedFiles | string> {
	const hashes = new Map<string, string>();
	const files = retainFiles ? new Map<string, Uint8Array>() : undefined;
	let manifestBytes: Uint8Array | undefined;
	let bytes = 0;
	let hasNodeModules = false;
	const tooLarge = `It's too large for a user plugin (over ${MAX_FILES} files or ${MAX_BYTES / 1024 / 1024} MB).`;
	const walk = async (relative: string, depth: number): Promise<string | undefined> => {
		if (depth > MAX_DEPTH) return "Its folders are nested too deeply.";
		const entries = await readdir(path.join(root, relative), { withFileTypes: true });
		for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
			if (entry.name === "node_modules") {
				hasNodeModules = true;
				continue;
			}
			if (entry.name.startsWith(".")) continue;
			const child = relative ? `${relative}/${entry.name}` : entry.name;
			if (entry.isDirectory()) {
				// Depth-first, in name order, so the digest is stable.
				// react-doctor-disable-next-line react-doctor/async-await-in-loop
				const problem = await walk(child, depth + 1);
				if (problem) return problem;
			} else if (entry.isFile()) {
				if (hashes.size >= MAX_FILES) return tooLarge;
				const fullPath = path.join(root, child);
				// react-doctor-disable-next-line react-doctor/async-await-in-loop
				const info = await stat(fullPath);
				if (bytes + info.size > MAX_BYTES) return tooLarge;
				// react-doctor-disable-next-line react-doctor/async-await-in-loop
				const content = await readFile(fullPath);
				bytes += content.byteLength;
				if (bytes > MAX_BYTES) return tooLarge;
				hashes.set(child, createHash("sha256").update(content).digest("hex"));
				if (child === MANIFEST_FILE) manifestBytes = content;
				files?.set(child, content);
			}
		}
		return undefined;
	};
	const problem = await walk("", 0);
	return (
		problem ?? {
			hashes,
			...(files ? { files } : {}),
			...(manifestBytes ? { manifestBytes } : {}),
			hasNodeModules,
		}
	);
}

function digest(hashes: ReadonlyMap<string, string>): string {
	const hash = createHash("sha256");
	for (const [file, fileHash] of [...hashes].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
		hash.update(`${file}\0${fileHash}\n`);
	}
	return hash.digest("hex");
}

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
