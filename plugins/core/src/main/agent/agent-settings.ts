import {
	KERNEL_OWNER,
	KernelError,
	type DomainObjectCaller,
	type PluginSdk,
} from "@kilo-desktop/kernel";

import { KiloAgentSettings } from "../../contracts";
import { updateAgentFile } from "./agent-files";
import type { KiloConfiguration } from "./KiloConfiguration";
import type { KiloConfigManager } from "./KiloConfigManager";

/** The source the disabled agents are written under in the app's Kilo config. */
const SOURCE_ID = "agent-settings";

/** Kilo Desktop's own settings pages (kilo.chat's Agents page) turn agents off; nothing else may. */
const CALLERS: ReadonlySet<string> = new Set(["kilo.core", "kilo.chat", "kilo.shell"]);

function assertCaller(caller: DomainObjectCaller): void {
	if (CALLERS.has(caller.pluginId)) return;
	if (caller.pluginId === KERNEL_OWNER && caller.process === "main") return;
	throw new KernelError("PERMISSION_DENIED", "Only Kilo Desktop's settings turn agents off.");
}

/**
 * The `kilo.core/agent-settings` domain object: agents turned off in Kilo
 * Desktop, written as `agent.<name>.disable` into the app's own Kilo config
 * through `KiloConfiguration` (so the user's config, shared with the Kilo
 * CLI and VS Code, is never touched, and the change restarts Kilo once).
 * The config file is the record: the disabled names are read back from the
 * entries this source owns at activation, so they survive app restarts.
 * `updateAgent` edits the user's own agent files, then reloads Kilo's global
 * directory (where the app lists agents) so the change shows at once; other
 * directories pick it up when Kilo next reloads them, as with Kilo's own save.
 * Changes run one at a time so each writes from the one before.
 */
export function activateAgentSettings(
	sdk: PluginSdk,
	options: {
		readonly configuration: Pick<KiloConfiguration, "set">;
		readonly kiloConfig: Pick<KiloConfigManager, "listOwnedEntryIds">;
		/** The user's own Kilo config folder, which holds their agents. */
		readonly userConfigDirectory: string;
		/**
		 * Makes Kilo read the user's agents again where the app lists them (its
		 * global directory); Kilo doesn't notice edits to agent files by itself.
		 */
		readonly reloadAgents: () => Promise<void>;
	},
): void {
	let disabled = new Set<string>();
	let pending: Promise<unknown> = Promise.resolve();
	function enqueue(change: () => Promise<void>) {
		const run = pending.then(change);
		pending = run.catch(() => undefined);
		return run;
	}
	const settings = sdk.domainObjects.provide(KiloAgentSettings, () => ({
		initialState: { disabled: [] },
		methods: {
			updateAgent: ({ name, changes }, caller) => {
				assertCaller(caller);
				return enqueue(async () => {
					await updateAgentFile(options.userConfigDirectory, name, changes);
					await options.reloadAgents();
				});
			},
			setDisabled: ({ name, disabled: off }, caller) => {
				assertCaller(caller);
				return enqueue(async () => {
					const next = new Set(disabled);
					if (off) next.add(name);
					else next.delete(name);
					await options.configuration.set(SOURCE_ID, {
						mcpEntries: {},
						agents: Object.fromEntries([...next].map((agent) => [agent, { disable: true }])),
						commands: {},
						plugins: {},
						skills: {},
					});
					disabled = next;
					settings.setState({ disabled: [...next].toSorted() });
				});
			},
		},
	}));
	pending = options.kiloConfig
		.listOwnedEntryIds("agent", SOURCE_ID)
		.then((ids) => {
			disabled = new Set(ids);
			settings.setState({ disabled: [...ids].toSorted() });
		})
		.catch((error: unknown) => sdk.logger.warn("Could not read the disabled agents", error));
}
