import { vi } from "vitest";

import { KernelError } from "@kilo-desktop/kernel";

import type { AgentServerManager, ServerInput } from "../../main/agent";
import { kiloInlineConfigContent } from "../../main/agent/kilo-inline-config";
import { listManagedKiloPluginFiles } from "../../main/agent/managed-kilo-plugins";
import type { KiloServerConnection, KiloServerStatus } from "../../main/agent/types";

export const CONNECTION: KiloServerConnection = {
	baseUrl: "http://127.0.0.1:4321",
	username: "kilo",
	password: "secret",
	version: "7.8.17",
	globalDirectory: "/home",
	gatewayOrigin: "https://api.kilo.ai",
};

/** Behaves like KiloServerManager without a process: records what each spawn saw. */
export class FakeServer implements AgentServerManager {
	status: KiloServerStatus = { status: "stopped" };
	readonly spawns: Record<string, string>[] = [];
	readonly telemetry: boolean[] = [];
	readonly endpoints: unknown[] = [];
	readonly restart = vi.fn(async () => {
		await this.stop();
		return this.ensureRunning();
	});
	#spawnedEnv: Record<string, string> | undefined;
	#spawnedEndpoint: unknown;
	#lastSpawnedInlineConfigContent: string | undefined;
	startGate: Promise<void> = Promise.resolve();
	/** Every start attempt, including failed ones (a spawn is counted only once ready). */
	attempts = 0;
	/** When set, each start fails with this status, as a CLI exiting during startup would. */
	startFailure: Extract<KiloServerStatus, { status: "error" }> | undefined;

	constructor(readonly input: ServerInput) {}

	get isRunning() {
		return this.status.status === "ready";
	}
	get isStarting() {
		return this.status.status === "starting";
	}
	get lastSpawnedInlineConfigContent() {
		return this.isRunning ? this.#lastSpawnedInlineConfigContent : undefined;
	}
	async previewInlineConfigContent() {
		const files = await listManagedKiloPluginFiles(this.input.directories.managedPluginDirectory);
		return kiloInlineConfigContent(files, CONNECTION.gatewayOrigin);
	}
	async ensureRunning() {
		if (!this.isRunning) {
			this.attempts += 1;
			this.#set({ status: "starting" });
			await this.startGate;
			if (this.startFailure) {
				this.#set(this.startFailure);
				throw new KernelError("BUSINESS", this.startFailure.message);
			}
			this.#spawnedEnv = this.input.contributedEnv.getMergedEnv();
			this.#spawnedEndpoint = this.input.webMcpEndpoint();
			this.#lastSpawnedInlineConfigContent = await this.previewInlineConfigContent();
			this.spawns.push(this.#spawnedEnv);
			this.endpoints.push(this.input.webMcpEndpoint());
			this.#set({ status: "ready", baseUrl: CONNECTION.baseUrl, version: CONNECTION.version });
		}
		return CONNECTION;
	}
	async stop() {
		this.#lastSpawnedInlineConfigContent = undefined;
		this.#set({ status: "stopped" });
	}
	async setTelemetryEnabled(enabled: boolean) {
		this.telemetry.push(enabled);
	}
	contributedEnvChangedSinceSpawn() {
		return (
			JSON.stringify(this.#spawnedEnv) !== JSON.stringify(this.input.contributedEnv.getMergedEnv())
		);
	}
	webMcpEndpointChangedSinceSpawn() {
		return this.isRunning && this.input.webMcpEndpoint() !== this.#spawnedEndpoint;
	}
	dispose() {
		this.#set({ status: "stopped" });
	}
	crash(message: string) {
		this.#set({ status: "error", message });
	}
	#set(status: KiloServerStatus) {
		this.status = status;
		this.input.onStatusChange(status);
	}
}
