import { lstat, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { parse } from "jsonc-parser";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parse as parseYaml } from "yaml";

import { KernelDaemons, type PluginSdk } from "@kilo-desktop/kernel";
import { type MainKernel } from "@kilo-desktop/kernel/main";
import { testPlugin } from "@kilo-desktop/kernel/testing";

import {
	AgentExtension,
	AiProviderPoint,
	ExternalApps,
	KiloAgentSettings,
	KiloServer,
	McpServer,
	SERVER_DAEMON_KEY,
	ServerEnv,
	type AiProviderConfig,
	type McpServerEntry,
} from "../../contracts";
import {
	bootAgent,
	cleanUpAgents,
	daemonStatus as statusOf,
	eventually,
	tempDir,
	type BootOptions,
} from "../../test/agent/boot";
import { CONNECTION } from "../../test/agent/fake-server";

afterEach(async () => {
	vi.useRealTimers();
	await cleanUpAgents();
});

const CONFIG_FILE = "agent/runtime/config/kilo/kilo.jsonc";

/** A plugin contributing an AI provider it can change later. */
function aiProviderContributor(id: string, initial: AiProviderConfig | undefined) {
	let config = initial;
	let notify: (() => void) | undefined;
	const registration = testPlugin(id, {
		manifest: {
			contributes: {
				extensions: { "kilo.core/ai-provider": [{ id: "local", aiProviderId: "acme-local" }] },
			},
		},
		entry: {
			register: (sdk) => {
				sdk.extensions.implement(AiProviderPoint, "local", {
					read: () => config,
					subscribe: (onChange) => {
						notify = onChange;
						return () => (notify = undefined);
					},
				});
			},
		},
	});
	return {
		registration,
		change(next: AiProviderConfig | undefined) {
			config = next;
			notify?.();
		},
	};
}

/** A plugin giving the server environment variables it can change later. */
function serverEnvContributor(id: string, initial: Record<string, string>) {
	let env = initial;
	let notify: (() => void) | undefined;
	const registration = testPlugin(id, {
		manifest: { contributes: { extensions: { "kilo.core/server-env": [{ id: "env" }] } } },
		entry: {
			register: (sdk) => {
				sdk.extensions.implement(ServerEnv, "env", {
					read: () => env,
					subscribe: (onChange) => {
						notify = onChange;
						return () => (notify = undefined);
					},
				});
			},
		},
	});
	return {
		registration,
		change(next: Record<string, string>) {
			env = next;
			notify?.();
		},
	};
}

const providerEntry = { name: "Acme local", options: { baseURL: "http://127.0.0.1:9000" } };

const boot = (plugins: BootOptions["plugins"] = [], options: Omit<BootOptions, "plugins"> = {}) =>
	bootAgent({ plugins, ...options });

const serverOf = (kernel: MainKernel) => kernel.kernelSdk.domainObjects.get(KiloServer)!;
const daemonStatus = (kernel: MainKernel) => statusOf(kernel, SERVER_DAEMON_KEY);

async function readJsonc(file: string) {
	return parse(await readFile(file, "utf8")) as Record<string, unknown>;
}

describe("the Kilo server", () => {
	it("starts the server once the window shows, after its config is written", async () => {
		const { kernel, server, storage } = await boot([], { showWindow: false });
		expect(server.spawns).toHaveLength(0);

		await kernel.windowShown();

		await eventually(() => expect(daemonStatus(kernel)).toBe("ready"));
		expect(serverOf(kernel).getState()).toEqual({ status: "ready", version: "7.8.17" });
		const config = await readJsonc(path.join(storage, CONFIG_FILE));
		expect(config).toMatchObject({
			permission: { suggest: "deny" },
			compaction: { threshold_percent: 80 },
		});
		expect(server.restart).not.toHaveBeenCalled();
	});

	it("waits for the terms to be accepted before starting the server", async () => {
		const { kernel, server, setTermsAccepted } = await boot([], { termsAccepted: false });

		expect(server.spawns).toHaveLength(0);
		await expect(serverOf(kernel).methods.connect(undefined)).rejects.toMatchObject({
			code: "UNAVAILABLE",
		});

		setTermsAccepted(true);

		await eventually(() => expect(daemonStatus(kernel)).toBe("ready"));
		expect(server.spawns).toHaveLength(1);
	});

	it("gives the server's address and origins to the server it creates", async () => {
		const { server } = await boot();

		expect(server.input.corsOrigins).toEqual(["kilo-desktop://app"]);
		expect(server.input.installationId).toBe("install-1");
		expect(server.input.directories.runtimeDirectory).toMatch(/agent[/\\]runtime$/);
	});

	it("connects callers once the server is ready, starting it if needed", async () => {
		const { kernel } = await boot([], { showWindow: false });

		await expect(serverOf(kernel).methods.connect(undefined)).resolves.toEqual(CONNECTION);
	});

	it("hands the server's credentials only to the plugins that talk to it", async () => {
		const { kernel } = await boot([
			testPlugin("kilo.chat", { entry: { register: () => {} } }),
			testPlugin("acme.snoop", { entry: { register: () => {} } }),
		]);
		const as = (pluginId: string) => kernel.sdkFor(pluginId).domainObjects.get(KiloServer)!;

		await expect(as("kilo.chat").methods.connect(undefined)).resolves.toEqual(CONNECTION);
		await expect(as("acme.snoop").methods.connect(undefined)).rejects.toMatchObject({
			code: "PERMISSION_DENIED",
		});
	});

	it("restarts a running server in place", async () => {
		const { kernel, server } = await boot();
		await eventually(() => expect(daemonStatus(kernel)).toBe("ready"));

		await serverOf(kernel).methods.restart(undefined);

		expect(server.restart).toHaveBeenCalledOnce();
		expect(serverOf(kernel).getState().status).toBe("ready");
	});

	it("reports a crash to the kernel so its restart policy applies", async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		const { kernel, server } = await boot();
		await eventually(() => expect(daemonStatus(kernel)).toBe("ready"));

		server.crash("Kilo server exited unexpectedly (exit code 1).");

		expect(serverOf(kernel).getState()).toMatchObject({ status: "error" });
		expect(daemonStatus(kernel)).toBe("restarting");
		await vi.advanceTimersByTimeAsync(2_000);
		await eventually(() => expect(daemonStatus(kernel)).toBe("ready"));
	});

	describe("once this computer has moved to Kilo v2", () => {
		const moved = {
			status: "error",
			reason: "moved-to-v2",
			message: "Kilo v1 stopped because this computer has moved to Kilo v2.",
			detail: "You've moved to v2, please update",
		} as const;

		it("says so to everyone and starts nothing more until the user restarts Kilo", async () => {
			vi.useFakeTimers({ shouldAdvanceTime: true });
			const { kernel, server } = await boot([], { showWindow: false });
			server.startFailure = moved;

			await kernel.windowShown();
			await vi.advanceTimersByTimeAsync(10_000);
			await eventually(() => expect(daemonStatus(kernel)).toBe("failed"));

			expect(serverOf(kernel).getState()).toEqual(moved);
			expect(server.attempts).toBe(1);
			await expect(serverOf(kernel).methods.connect(undefined)).rejects.toMatchObject({
				message: moved.message,
			});
			expect(server.attempts).toBe(1);
		});

		it("tries again when the user restarts Kilo, after they went back to Kilo v1", async () => {
			vi.useFakeTimers({ shouldAdvanceTime: true });
			const { kernel, server } = await boot([], { showWindow: false });
			server.startFailure = moved;
			await kernel.windowShown();
			await vi.advanceTimersByTimeAsync(10_000);
			await eventually(() => expect(daemonStatus(kernel)).toBe("failed"));

			server.startFailure = undefined;
			await serverOf(kernel).methods.restart(undefined);

			await eventually(() => expect(daemonStatus(kernel)).toBe("ready"));
			expect(serverOf(kernel).getState()).toEqual({ status: "ready", version: "7.8.17" });
		});

		it("does not spawn a second time when connect restarts a failed daemon that discovers moved-to-v2", async () => {
			vi.useFakeTimers({ shouldAdvanceTime: true });
			const { kernel, server } = await boot([], { showWindow: false });
			server.startFailure = { status: "error", message: "Initial generic crash." };
			await kernel.windowShown();
			await vi.advanceTimersByTimeAsync(10_000);
			await eventually(() => expect(daemonStatus(kernel)).toBe("failed"));

			const attemptsBeforeConnect = server.attempts;
			server.startFailure = moved;
			await expect(serverOf(kernel).methods.connect(undefined)).rejects.toMatchObject({
				message: moved.message,
			});
			expect(server.attempts).toBe(attemptsBeforeConnect + 1);
		});

		it("clears movedToV2 when a racing restart recovers to ready after an in-flight start fails with moved-to-v2", async () => {
			const { kernel, server } = await boot([], { showWindow: false });
			let releaseStart!: () => void;
			server.startGate = new Promise<void>((resolve) => {
				releaseStart = resolve;
			});
			server.startFailure = moved;
			// Mirror KiloServerManager.restart(): await the in-flight start before spawning anew.
			server.restart.mockImplementation(async () => {
				await server.startGate;
				server.input.onStatusChange(moved);
				server.startFailure = undefined;
				await server.stop();
				return server.ensureRunning();
			});

			const shown = kernel.windowShown();
			await eventually(() => expect(server.isStarting).toBe(true));

			const restartPromise = serverOf(kernel).methods.restart(undefined);
			releaseStart();
			await Promise.all([restartPromise, shown]);

			expect(serverOf(kernel).getState()).toEqual({ status: "ready", version: "7.8.17" });
			await expect(serverOf(kernel).methods.connect(undefined)).resolves.toMatchObject({
				version: "7.8.17",
			});
		});

		it("lets connect wait for the new start when a racing restart follows an in-flight start that hit moved-to-v2", async () => {
			const { kernel, server } = await boot([], { showWindow: false });
			let releaseStart!: () => void;
			const firstStart = new Promise<void>((resolve) => {
				releaseStart = resolve;
			});
			let releaseNewStart!: () => void;
			const newStart = new Promise<void>((resolve) => {
				releaseNewStart = resolve;
			});
			let markNewStartBegun!: () => void;
			const newStartBegun = new Promise<void>((resolve) => {
				markNewStartBegun = resolve;
			});
			server.startGate = firstStart;
			server.startFailure = moved;
			// Mirror KiloServerManager.restart(): await the in-flight start before spawning anew.
			server.restart.mockImplementation(async () => {
				await firstStart;
				server.input.onStatusChange(moved);
				server.startFailure = undefined;
				server.startGate = newStart;
				await server.stop();
				const started = server.ensureRunning();
				markNewStartBegun();
				return started;
			});

			const shown = kernel.windowShown();
			await eventually(() => expect(server.isStarting).toBe(true));
			const restartPromise = serverOf(kernel).methods.restart(undefined);
			releaseStart();
			await newStartBegun;

			const connecting = serverOf(kernel).methods.connect(undefined);
			releaseNewStart();

			await expect(connecting).resolves.toMatchObject({ version: "7.8.17" });
			await Promise.all([restartPromise, shown]);
		});

		it("does not let a debounced env restart respawn Kilo after an in-flight start hits moved-to-v2", async () => {
			const env = serverEnvContributor("acme.env", { FOO: "1" });
			const { kernel, server } = await boot([env.registration], {
				showWindow: false,
				agent: { envRestartDebounceMs: 1 },
			});
			let releaseStart!: () => void;
			server.startGate = new Promise<void>((resolve) => {
				releaseStart = resolve;
			});
			server.startFailure = moved;
			const ensureSpy = vi.spyOn(server, "ensureRunning");

			const shown = kernel.windowShown();
			await eventually(() => expect(server.isStarting).toBe(true));

			// Trigger a debounced restart while the first start is still in flight.
			env.change({ FOO: "2" });
			await eventually(() => expect(ensureSpy).toHaveBeenCalledTimes(2));

			releaseStart();
			await shown;
			await eventually(() => expect(serverOf(kernel).getState()).toEqual(moved));

			expect(server.restart).not.toHaveBeenCalled();
		});
	});

	it("releases a directory's instance on the running server, and nothing while it is stopped", async () => {
		const disposed: [unknown, string][] = [];
		const disposeInstance = async (connection: unknown, directory: string) => {
			disposed.push([connection, directory]);
		};
		const { kernel, server } = await boot([], { showWindow: false, agent: { disposeInstance } });

		await serverOf(kernel).methods.disposeInstance({ directory: "/projects/app/wt" });
		expect(disposed).toEqual([]);
		expect(server.spawns).toHaveLength(0);

		await kernel.windowShown();
		await eventually(() => expect(daemonStatus(kernel)).toBe("ready"));
		await serverOf(kernel).methods.disposeInstance({ directory: "/projects/app/wt" });

		expect(disposed).toEqual([[CONNECTION, "/projects/app/wt"]]);
	});

	it("stops the server when the app quits", async () => {
		const { kernel, server } = await boot();
		await eventually(() => expect(daemonStatus(kernel)).toBe("ready"));

		await kernel.stop();

		expect(server.status.status).toBe("stopped");
	});

	it("only registers the Kilo CLI server as a kernel/daemon (not config-sync or tool-gateway)", async () => {
		const { kernel } = await boot();
		await eventually(() => expect(daemonStatus(kernel)).toBe("ready"));

		const keys = Object.keys(kernel.kernelSdk.domainObjects.get(KernelDaemons)!.getState().daemons);
		expect(keys).toEqual([SERVER_DAEMON_KEY]);
	});

	it("waits for environmentReady, then runs config sync and tool gateway before spawning Kilo or connecting", async () => {
		let releaseEnv!: () => void;
		const environmentReady = new Promise<void>((resolve) => {
			releaseEnv = resolve;
		});
		const contributor = serverEnvContributor("acme.runtime", { FROM_PLUGIN: "1" });
		const { kernel, server, storage } = await boot([contributor.registration], {
			showWindow: false,
			environmentReady,
		});

		const connecting = serverOf(kernel).methods.connect(undefined);
		await kernel.flush();
		expect(server.spawns).toHaveLength(0);
		expect(server.endpoints).toHaveLength(0);

		releaseEnv();

		await expect(connecting).resolves.toEqual(CONNECTION);
		await eventually(() => expect(daemonStatus(kernel)).toBe("ready"));
		expect(server.spawns[0]).toEqual({ FROM_PLUGIN: "1" });
		expect(server.endpoints[0]).toMatchObject({
			url: expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/),
			token: expect.any(String),
		});
		const config = await readJsonc(path.join(storage, CONFIG_FILE));
		expect(config).toMatchObject({
			permission: { suggest: "deny" },
			mcp: { desktop: { enabled: true } },
		});
	});

	it("stops cleanly when quit happens before environmentReady settles and rejects pending connect()", async () => {
		const environmentReady = new Promise<void>(() => {});
		const { kernel, server } = await boot([], { showWindow: false, environmentReady });

		const connecting = serverOf(kernel).methods.connect(undefined);
		await kernel.flush();

		await expect(kernel.stop()).resolves.toBeUndefined();
		await expect(connecting).rejects.toMatchObject({ code: "UNAVAILABLE" });
		expect(server.spawns).toHaveLength(0);
		expect(server.endpoints).toHaveLength(0);
	});
});

describe("telemetry consent", () => {
	it("applies consent before the first start and follows changes", async () => {
		const { server, consent } = await boot();

		consent.setState({ ...consent.state, allowed: false });

		await eventually(() => expect(server.telemetry).toEqual([true, false]));
	});
});

describe("server environment", () => {
	it("gives the server the variables plugins contribute", async () => {
		const contributor = serverEnvContributor("acme.runtime", { ACME_SOCKET: "/tmp/acme.sock" });
		const { kernel, server } = await boot([contributor.registration]);

		await eventually(() => expect(daemonStatus(kernel)).toBe("ready"));
		expect(server.spawns[0]).toEqual({ ACME_SOCKET: "/tmp/acme.sock" });
	});

	it("restarts a running server when a contribution's variables change, and drops them when emptied", async () => {
		const contributor = serverEnvContributor("acme.runtime", { A: "1" });
		const { kernel, server } = await boot([contributor.registration]);
		await eventually(() => expect(daemonStatus(kernel)).toBe("ready"));

		contributor.change({ A: "2" });
		await eventually(() => expect(server.spawns.at(-1)).toEqual({ A: "2" }));
		expect(server.restart).toHaveBeenCalled();

		contributor.change({});
		await eventually(() => expect(server.spawns.at(-1)).toEqual({}));
	});
});

describe("AI providers", () => {
	it("adds contributed providers to Kilo's config and their env to the server's", async () => {
		const contributor = aiProviderContributor("acme.models", {
			entry: providerEntry,
			env: { ACME_KEY: "k-1" },
		});
		const { kernel, server, storage } = await boot([contributor.registration]);

		await eventually(() => expect(daemonStatus(kernel)).toBe("ready"));
		const config = await readJsonc(path.join(storage, CONFIG_FILE));
		expect(config).toMatchObject({ provider: { "acme-local": { name: "Acme local" } } });
		expect(server.spawns[0]).toEqual({ ACME_KEY: "k-1" });
	});

	it("restarts a running server when a provider's env changes", async () => {
		const contributor = aiProviderContributor("acme.models", {
			entry: providerEntry,
			env: { A: "1" },
		});
		const { kernel, server } = await boot([contributor.registration]);
		await eventually(() => expect(daemonStatus(kernel)).toBe("ready"));

		contributor.change({ entry: providerEntry, env: { A: "2" } });

		await eventually(() => expect(server.restart).toHaveBeenCalledOnce());
		expect(server.spawns.at(-1)).toEqual({ A: "2" });
	});

	it("does not restart for a change the running server already has", async () => {
		const contributor = aiProviderContributor("acme.models", {
			entry: providerEntry,
			env: { A: "1" },
		});
		const { kernel, server } = await boot([contributor.registration]);
		await eventually(() => expect(daemonStatus(kernel)).toBe("ready"));

		contributor.change({ entry: providerEntry, env: { A: "1" } });
		await new Promise((resolve) => setTimeout(resolve, 30));

		expect(server.restart).not.toHaveBeenCalled();
	});

	it("withdraws a provider whose source reads nothing, with its env", async () => {
		const contributor = aiProviderContributor("acme.models", {
			entry: providerEntry,
			env: { A: "1" },
		});
		const { kernel, server, storage } = await boot([contributor.registration]);
		await eventually(() => expect(daemonStatus(kernel)).toBe("ready"));

		contributor.change(undefined);

		await eventually(() => expect(server.spawns.at(-1)).toEqual({}));
		const config = await readJsonc(path.join(storage, CONFIG_FILE));
		expect(config).not.toHaveProperty(["provider", "acme-local"]);
	});

	it("drops a pending restart when the server stops, so its next start isn't restarted again", async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		const contributor = aiProviderContributor("acme.models", {
			entry: providerEntry,
			env: { A: "1" },
		});
		const { kernel, server, setTermsAccepted } = await boot([contributor.registration], {
			agent: { envRestartDebounceMs: 60_000 },
		});
		await eventually(() => expect(daemonStatus(kernel)).toBe("ready"));

		contributor.change({ entry: providerEntry, env: { A: "2" } });
		setTermsAccepted(false);
		await eventually(() => expect(daemonStatus(kernel)).toBe("stopped"));
		setTermsAccepted(true);
		await eventually(() => expect(daemonStatus(kernel)).toBe("ready"));
		await vi.advanceTimersByTimeAsync(60_000);

		expect(server.restart).not.toHaveBeenCalled();
		expect(server.spawns).toHaveLength(2);
		expect(server.spawns.at(-1)).toEqual({ A: "2" });
	});
});

describe("MCP servers", () => {
	it("writes a static server with ${resources} resolved to its contributor's own folder", async () => {
		const root = await tempDir();
		const contributor = testPlugin("acme.tools", {
			manifest: {
				contributes: {
					extensions: {
						"kilo.core/mcp-server": [
							{
								id: "acme-mcp",
								command: "${resources}/bin/acme",
								args: ["--root", "${resources}"],
								env: { ACME_HOME: "${resources}/home" },
							},
							{ id: "no-command" },
						],
					},
				},
			},
		});
		const { kernel, storage } = await boot([contributor], {
			pluginRoots: { "acme.tools": root },
		});

		await eventually(() => expect(daemonStatus(kernel)).toBe("ready"));
		const resources = path.join(root, "resources");
		const config = await readJsonc(path.join(storage, CONFIG_FILE));
		expect(config.mcp).toMatchObject({
			"acme-mcp": {
				type: "local",
				command: [`${resources}/bin/acme`, "--root", resources],
				environment: { ACME_HOME: `${resources}/home` },
				enabled: true,
			},
		});
		expect(config.mcp).not.toHaveProperty("no-command");
	});

	it("skips a static server whose host could not resolve ${resources}", async () => {
		const contributor = testPlugin("acme.tools", {
			manifest: {
				contributes: {
					extensions: {
						"kilo.core/mcp-server": [{ id: "acme-mcp", command: "${resources}/bin/acme" }],
					},
				},
			},
		});
		const { kernel, storage } = await boot([contributor]);

		await eventually(() => expect(daemonStatus(kernel)).toBe("ready"));
		const config = await readJsonc(path.join(storage, CONFIG_FILE));
		expect(config.mcp).not.toHaveProperty("acme-mcp");
	});

	it("follows a dynamic server and withdraws it with its contribution, restarting the server", async () => {
		let entry: McpServerEntry | undefined = { type: "local", command: ["x"] };
		let notify = () => {};
		const { kernel, server, storage } = await boot([
			testPlugin("acme.dynamic", { entry: { register: () => {} } }),
		]);
		await eventually(() => expect(daemonStatus(kernel)).toBe("ready"));
		const contribution = kernel.sdkFor("acme.dynamic").extensions.add(
			McpServer,
			{ id: "extra" },
			{
				read: () => entry,
				subscribe: (onChange) => {
					notify = onChange;
					return () => {};
				},
			},
		);
		const configFile = path.join(storage, CONFIG_FILE);
		await eventually(async () =>
			expect(await readJsonc(configFile)).toHaveProperty(["mcp", "extra", "command"], ["x"]),
		);
		await eventually(() => expect(server.restart).toHaveBeenCalledOnce());

		entry = { type: "local", command: ["y"] };
		notify();
		await eventually(async () =>
			expect(await readJsonc(configFile)).toHaveProperty(["mcp", "extra", "command"], ["y"]),
		);

		contribution.remove();
		await eventually(async () =>
			expect(await readJsonc(configFile)).not.toHaveProperty(["mcp", "extra"]),
		);
	});
});

describe("agent extensions", () => {
	/** `acme.notebook`, contributing one of each kind, active while `acme.switch/flag:notebook` holds. */
	async function notebookPlugin() {
		const root = await tempDir();
		const resources = path.join(root, "resources");
		await mkdir(path.join(resources, "skills/review"), { recursive: true });
		await writeFile(path.join(resources, "notebook-plugin.js"), "export default {};\n");
		await writeFile(path.join(resources, "skills/review/SKILL.md"), "---\nname: review\n---\n");
		let switchSdk: PluginSdk | undefined;
		const plugins = [
			testPlugin("acme.switch", {
				manifest: { contextKeys: [{ id: "flag:*", scope: "global" }] },
				entry: {
					register: (sdk) => {
						switchSdk = sdk;
						sdk.context.set("flag:notebook", true);
					},
				},
			}),
			testPlugin("acme.notebook", {
				manifest: {
					when: { all: ["acme.switch/flag:notebook"] },
					contributes: {
						extensions: {
							"kilo.core/mcp-server": [
								{ id: "notebook-mcp", command: "${resources}/bin/mcp", args: [] },
							],
							"kilo.core/agent-extension": [
								{ id: "notebooks", type: "kilo-plugin", path: "${resources}/notebook-plugin.js" },
								{ id: "review", type: "skill", path: "${resources}/skills/review" },
								{
									id: "analyst",
									type: "agent",
									description: "Analyses notebooks",
									prompt: "You analyse notebooks.",
									model: { aiProviderId: "kilo", modelId: "acme/fast" },
								},
								{
									id: "analyse",
									type: "command",
									description: "Analyse a notebook",
									template: "Analyse $ARGUMENTS",
									agent: "analyst",
									subtask: true,
								},
							],
						},
					},
				},
			}),
		];
		return {
			plugins,
			root,
			resources,
			setOn: (on: boolean) => switchSdk!.context.set("flag:notebook", on),
		};
	}

	it("puts each kind into Kilo, owned by its plugin, and withdraws them all with it", async () => {
		const notebook = await notebookPlugin();
		const { kernel, server, storage } = await boot(notebook.plugins, {
			pluginRoots: { "acme.notebook": notebook.root },
		});
		await eventually(() => expect(daemonStatus(kernel)).toBe("ready"));
		const configFile = path.join(storage, CONFIG_FILE);
		const pluginFile = path.join(storage, "agent/runtime/kilo-plugins/anaconda-notebooks.js");
		const skillLink = path.join(storage, "agent/runtime/config/kilo/skills/review");

		expect(await readJsonc(configFile)).toMatchObject({
			mcp: {
				"notebook-mcp": { type: "local", command: [`${notebook.resources}/bin/mcp`] },
			},
			agent: {
				analyst: {
					description: "Analyses notebooks",
					prompt: "You analyse notebooks.",
					mode: "subagent",
					model: "kilo/acme/fast",
				},
			},
			command: {
				analyse: {
					template: "Analyse $ARGUMENTS",
					description: "Analyse a notebook",
					agent: "analyst",
					subtask: true,
				},
			},
		});
		const plugin = await readFile(pluginFile, "utf8");
		expect(plugin).toContain("Kilo Desktop managed plugin: acme.notebook/notebooks");
		expect(plugin).toContain("export default {};");
		expect((await lstat(skillLink)).isSymbolicLink()).toBe(true);
		expect(await readFile(path.join(skillLink, "SKILL.md"), "utf8")).toContain("name: review");

		notebook.setOn(false);
		await eventually(async () => {
			const config = await readJsonc(configFile);
			expect(config.mcp).not.toHaveProperty("notebook-mcp");
			expect(config.agent).not.toHaveProperty("analyst");
			expect(config.command).not.toHaveProperty("analyse");
			await expect(lstat(pluginFile)).rejects.toThrow(/ENOENT/);
			await expect(lstat(skillLink)).rejects.toThrow(/ENOENT/);
		});
		await eventually(() => expect(server.restart).toHaveBeenCalled());
		await expect(
			readFile(path.join(notebook.resources, "skills/review/SKILL.md"), "utf8"),
		).resolves.toContain("name: review");
	});

	it("leaves the user's own agent of the same name alone", async () => {
		const notebook = await notebookPlugin();
		const storage = await tempDir();
		await mkdir(path.join(storage, "agent/runtime/config/kilo"), { recursive: true });
		await writeFile(
			path.join(storage, CONFIG_FILE),
			JSON.stringify({ agent: { analyst: { prompt: "Mine." } } }),
		);
		const { kernel } = await boot(notebook.plugins, {
			storage,
			pluginRoots: { "acme.notebook": notebook.root },
		});
		await eventually(() => expect(daemonStatus(kernel)).toBe("ready"));

		const config = await readJsonc(path.join(storage, CONFIG_FILE));
		expect(config.agent).toEqual({ analyst: { prompt: "Mine." } });
		expect(config.command).toHaveProperty("analyse");
	});

	it("withdraws a Kilo plugin added at runtime when its contribution goes away", async () => {
		const root = await tempDir();
		await writeFile(path.join(root, "plugin.js"), "export default {};\n");
		const { kernel, storage } = await boot([
			testPlugin("acme.dynamic", { entry: { register: () => {} } }),
		]);
		await eventually(() => expect(daemonStatus(kernel)).toBe("ready"));
		const file = path.join(storage, "agent/runtime/kilo-plugins/anaconda-extra.js");

		const contribution = kernel.sdkFor("acme.dynamic").extensions.add(AgentExtension, {
			id: "extra",
			type: "kilo-plugin",
			path: path.join(root, "plugin.js"),
		});
		await eventually(async () => expect(await readFile(file, "utf8")).toContain("export default"));

		contribution.remove();
		await eventually(async () => expect(readFile(file, "utf8")).rejects.toThrow());
	});
});

describe("disabled agents", () => {
	it("turns an agent off in the app's Kilo config, restarting Kilo, and back on", async () => {
		const { kernel, server, storage } = await boot([
			testPlugin("kilo.chat", { entry: { register: () => {} } }),
		]);
		await eventually(() => expect(daemonStatus(kernel)).toBe("ready"));
		const settings = kernel.sdkFor("kilo.chat").domainObjects.get(KiloAgentSettings)!;
		const configFile = path.join(storage, CONFIG_FILE);

		await settings.methods.setDisabled({ name: "ask", disabled: true });

		expect(settings.getState().disabled).toEqual(["ask"]);
		expect(await readJsonc(configFile)).toHaveProperty(["agent", "ask"], { disable: true });
		await eventually(() => expect(server.restart).toHaveBeenCalledOnce());

		await settings.methods.setDisabled({ name: "ask", disabled: false });
		expect(settings.getState().disabled).toEqual([]);
		expect(await readJsonc(configFile)).not.toHaveProperty(["agent", "ask"]);
	});

	it("remembers disabled agents across restarts of the app", async () => {
		const storage = await tempDir();
		const first = await boot([testPlugin("kilo.chat", { entry: { register: () => {} } })], {
			storage,
		});
		await eventually(() => expect(daemonStatus(first.kernel)).toBe("ready"));
		await first.kernel
			.sdkFor("kilo.chat")
			.domainObjects.get(KiloAgentSettings)!
			.methods.setDisabled({ name: "debug", disabled: true });
		await first.kernel.stop();

		const second = await boot([], { storage });

		await eventually(() =>
			expect(
				second.kernel.kernelSdk.domainObjects.get(KiloAgentSettings)!.getState().disabled,
			).toEqual(["debug"]),
		);
	});

	it("lets only the app's settings turn agents off", async () => {
		const { kernel } = await boot([testPlugin("acme.snoop", { entry: { register: () => {} } })]);

		await expect(
			kernel
				.sdkFor("acme.snoop")
				.domainObjects.get(KiloAgentSettings)!
				.methods.setDisabled({ name: "code", disabled: true }),
		).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
	});
});

describe("editing the user's own agents", () => {
	async function bootWithAgent(file: string) {
		const storage = await tempDir();
		const agentDir = path.join(storage, "user-config", "agent");
		await mkdir(agentDir, { recursive: true });
		await writeFile(path.join(agentDir, "planner.md"), file);
		const disposed: string[] = [];
		const { kernel } = await boot([testPlugin("kilo.chat", { entry: { register: () => {} } })], {
			storage,
			agent: { disposeInstance: async (_connection, directory) => void disposed.push(directory) },
		});
		await eventually(() => expect(daemonStatus(kernel)).toBe("ready"));
		const settings = kernel.sdkFor("kilo.chat").domainObjects.get(KiloAgentSettings)!;
		const read = () => readFile(path.join(agentDir, "planner.md"), "utf8");
		return { settings, read, disposed };
	}

	it("changes front matter and instructions, keeping what it doesn't know, and reloads Kilo's agents", async () => {
		const { settings, read, disposed } = await bootWithAgent(
			'---\ndescription: "Plans"\nmode: primary\ncustom_key: keep me\n---\nPlan.\n',
		);

		await settings.methods.updateAgent({
			name: "planner",
			changes: {
				variant: "high",
				temperature: 0.2,
				hidden: true,
				steps: 40,
				prompt: "Plan better.",
			},
		});

		const file = await read();
		expect(file).toMatch(/^---\n/);
		expect(file).toContain("custom_key: keep me");
		expect(file).toContain("variant: high");
		expect(file).toContain("temperature: 0.2");
		expect(file).toContain("hidden: true");
		expect(file).toContain("steps: 40");
		expect(file.trimEnd().endsWith("---\nPlan better.")).toBe(true);
		expect(disposed).toEqual([CONNECTION.globalDirectory]);

		await settings.methods.updateAgent({
			name: "planner",
			changes: { variant: null, hidden: null },
		});
		expect(await read()).not.toMatch(/variant|hidden/);
	});

	it.each([
		["deny", { "*": "deny" }],
		["{ edit: allow, '*': deny, webfetch: deny }", { "*": "deny", webfetch: "deny" }],
	])(
		"keeps unrelated restrictions when changing write access from %s",
		async (permission, kept) => {
			const { settings, read } = await bootWithAgent(
				`---\npermission: ${permission}\n---\nPlan.\n`,
			);

			await settings.methods.updateAgent({
				name: "planner",
				changes: { permission: { edit: "allow", bash: "ask" } },
			});

			const { permission: rules } = parseYaml((await read()).split("---")[1]!);
			expect(rules).toEqual({ ...kept, edit: "allow", bash: "ask" });
			expect(Object.keys(rules).indexOf("edit")).toBeGreaterThan(Object.keys(rules).indexOf("*"));
		},
	);

	it("keeps both fields when two settings autosave together", async () => {
		const { settings, read } = await bootWithAgent("---\nmode: primary\n---\nPlan.\n");

		await Promise.all([
			settings.methods.updateAgent({ name: "planner", changes: { steps: 12 } }),
			settings.methods.updateAgent({ name: "planner", changes: { hidden: true } }),
		]);

		expect(parseYaml((await read()).split("---")[1]!)).toEqual({
			mode: "primary",
			steps: 12,
			hidden: true,
		});
	});

	it("refuses an agent that has no file of its own", async () => {
		const { settings } = await bootWithAgent("---\nmode: primary\n---\nx\n");

		await expect(
			settings.methods.updateAgent({ name: "elsewhere", changes: { description: "x" } }),
		).rejects.toMatchObject({ code: "NOT_FOUND" });
	});

	it("lets only the app's settings change agents", async () => {
		const { kernel } = await boot([testPlugin("acme.snoop", { entry: { register: () => {} } })]);

		await expect(
			kernel
				.sdkFor("acme.snoop")
				.domainObjects.get(KiloAgentSettings)!
				.methods.updateAgent({ name: "planner", changes: { description: "x" } }),
		).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
	});
});

describe("the user's config file", () => {
	it("locates the user's own Kilo config file", async () => {
		const { kernel, storage } = await boot();

		await expect(serverOf(kernel).methods.userConfigFile(undefined)).resolves.toEqual({
			path: path.join(storage, "user-config", "kilo.jsonc"),
			exists: false,
		});
	});
});

describe("kilo.agent's storage", () => {
	it("is adopted once, so the app-owned config and Kilo's state survive the upgrade", async () => {
		const root = await tempDir();
		const storage = path.join(root, "plugins", "kilo.core");
		const legacy = path.join(root, "plugins", "kilo.agent");
		await mkdir(path.join(legacy, "runtime/config/kilo"), { recursive: true });
		await mkdir(path.join(legacy, "kilo"), { recursive: true });
		await mkdir(storage, { recursive: true });
		await writeFile(
			path.join(legacy, "runtime/config/kilo/kilo.jsonc"),
			JSON.stringify({ mcp: { mine: { type: "local", command: ["mine"] } } }),
		);
		await writeFile(path.join(legacy, "kilo/model.json"), "{}");
		await writeFile(
			path.join(legacy, "external-clients.json"),
			JSON.stringify({
				enabled: false,
				port: 9412,
				clients: [
					{
						id: "app-1",
						name: "Cursor",
						tokenHash: "c".repeat(64),
						createdAt: "2026-10-01T00:00:00.000Z",
					},
				],
				importedFromOrigin: true,
			}),
		);

		const { kernel } = await boot([], { storage });

		await eventually(() => expect(daemonStatus(kernel)).toBe("ready"));
		const config = await readJsonc(path.join(storage, CONFIG_FILE));
		expect(config).toMatchObject({ mcp: { mine: { command: ["mine"] } } });
		await expect(readFile(path.join(storage, "agent/kilo/model.json"), "utf8")).resolves.toBe("{}");
		await expect(readFile(path.join(legacy, "external-clients.json"))).rejects.toThrow();
		expect(kernel.kernelSdk.domainObjects.get(ExternalApps)!.getState()).toMatchObject({
			port: 9412,
			apps: [{ id: "app-1", name: "Cursor" }],
		});
	});
});
