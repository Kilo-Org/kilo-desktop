import { mainHost, type PluginSdk } from "@kilo-desktop/kernel";

import type { AgentOptions, ServerInput } from "./index";
import { createKiloChatClient } from "./conversations";
import { resolveKiloInstallation } from "./installation";
import { KiloServerManager, type KiloInstallation } from "./KiloServerManager";
import { originExternalClientsFile } from "./tool-gateway";
import { resolveUserConfigDirectory } from "./user-config-directory";

export { resolveUserConfigDirectory };

/**
 * Finds the bundled CLI when the server first spawns, so a missing binary
 * fails the server service (with its message in Diagnostics) instead of
 * failing plugin activation.
 */
function lazyInstallation(sdk: PluginSdk): KiloInstallation {
	let resolved: KiloInstallation | undefined;
	const resolve = () =>
		(resolved ??= resolveKiloInstallation({
			resourceRoots: [mainHost(sdk).assets?.resolve("resources/kilo") ?? ""],
		}));
	return {
		get executablePath() {
			return resolve().executablePath;
		},
		get treeSitterWasmDirectory() {
			return resolve().treeSitterWasmDirectory;
		},
		get custom() {
			return resolve().custom ?? false;
		},
	};
}

function createKiloServer(input: ServerInput, sdk: PluginSdk): KiloServerManager {
	return new KiloServerManager({
		installation: lazyInstallation(sdk),
		...input.directories,
		...(input.installationId !== undefined ? { installationId: input.installationId } : {}),
		corsOrigins: input.corsOrigins,
		fetch: mainHost(sdk).net.fetch,
		logger: sdk.logger,
		onStatusChange: input.onStatusChange,
		contributedEnv: input.contributedEnv,
		webMcpEndpoint: input.webMcpEndpoint,
	});
}

/** The real Kilo CLI server and its chats, adopting origin's external AI apps once. */
export function productionAgentOptions(sdk: PluginSdk): AgentOptions {
	return {
		createServer: createKiloServer,
		createChatClient: (connection) => createKiloChatClient(connection, mainHost(sdk).net.fetch),
		// Read when used: activation runs before the login shell's environment
		// (which may set XDG_CONFIG_HOME) is in place.
		get userConfigDirectory() {
			return resolveUserConfigDirectory();
		},
		originExternalClients: originExternalClientsFile(mainHost(sdk).storage.dir),
	};
}
