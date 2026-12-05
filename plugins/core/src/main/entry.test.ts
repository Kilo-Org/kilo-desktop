import { EventEmitter } from "node:events";
import path from "node:path";
import { PassThrough } from "node:stream";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
	KernelDataCollection,
	KernelFlags,
	KernelIdentity,
	KernelTelemetry,
} from "@kilo-desktop/kernel";
import { createMainKernel } from "@kilo-desktop/kernel/main";
import { createMemoryStorage, createTestHost } from "@kilo-desktop/kernel/testing";

import manifest from "../../plugin.json";
import {
	CORE_DEFINITIONS,
	EXTERNAL_AI_APPS_FLAG,
	KILO_TERMS_VERSION,
	KiloAccount,
	KiloServer,
	KiloTerms,
	KiloWorkStyle,
	Models,
	type KiloProfile,
} from "../contracts";
import { cleanUpAgents, eventually, onCleanUp, tempDir } from "../test/agent/boot";
import { FakeKiloChats } from "../test/agent/fake-kilo-chats";
import { FakeServer } from "../test/agent/fake-server";
import type { KiloAccountClient } from "./account";
import { inMemoryTerms } from "./account/terms";
import { STOP_SIGN_IN_CANCEL_TIMEOUT_MS, type AgentOptions, type ServerInput } from "./agent";
import {
	FORCE_KILL_WAIT_MS,
	KILO_SERVER_SHUTDOWN_TIMEOUT_MS,
	KiloServerManager,
	TASKKILL_TIMEOUT_MS,
	type KiloChildProcess,
} from "./agent/KiloServerManager";
import { createCoreMainEntry } from "./entry";
import { DefaultsOnlyProvider } from "./flags/defaults-provider";
import { createFakeKiloClient } from "./models/test-kilo-client";
import { createFakeWorkStyleClient } from "./work-style/test-work-style-client";

const PROFILE: KiloProfile = {
	profile: { email: "ada@example.com", organizations: [] },
	balance: null,
	kiloPass: null,
	currentOrgId: null,
};

const signedInAccount: KiloAccountClient = {
	authStatus: async () => ({ authenticated: true }),
	profile: async () => PROFILE,
	authorize: async () => ({ url: "https://app.kilo.ai/device" }),
	callback: async () => undefined,
	confirm: async () => ({
		displayName: "Ada Lovelace",
		account: { email: "ada@example.com", name: "Ada Lovelace" },
		confirmationRequired: false,
	}),
	cancel: async () => {},
	signOut: async () => {},
	setOrganization: async () => {},
	dispose: async () => {},
};

afterEach(cleanUpAgents);

/** Boots the real kilo.core entry, every area wired to fakes, the way the app does. */
async function bootCore(
	options: {
		account?: KiloAccountClient;
		onServer?: (server: FakeServer) => void;
		agent?: Partial<AgentOptions>;
	} = {},
) {
	const storage = await tempDir("kilo-core-entry-");
	const delivered: string[] = [];
	const models = createFakeKiloClient({
		list: {
			all: [{ id: "kilo", name: "Kilo", source: "api", env: [], models: {} }],
			connected: ["kilo"],
		},
	});
	const entry = createCoreMainEntry({
		account: () => ({
			createClient: () => options.account ?? signedInAccount,
			termsStorage: inMemoryTerms({ version: null, acceptedAt: null, linkedAccounts: [] }),
		}),
		agent: () => ({
			createServer: (input) => {
				const server = new FakeServer(input);
				options.onServer?.(server);
				return server;
			},
			createChatClient: () => new FakeKiloChats(),
			userConfigDirectory: path.join(storage, "user-config"),
			envRestartDebounceMs: 5,
			...options.agent,
		}),
		models: () => ({
			createClient: () => models.client,
			fetch: vi.fn(async () => Response.json({ data: [] })),
		}),
		workStyle: () => ({ createClient: () => createFakeWorkStyleClient().client }),
		flags: () => ({ createProvider: () => new DefaultsOnlyProvider() }),
		telemetry: () => ({
			createProvider: () => ({
				track: async ({ event }) => void delivered.push(event),
				dispose: async () => {},
			}),
		}),
	});
	const kernel = createMainKernel({
		host: createTestHost({ rendererOrigins: ["kilo-desktop://app"] }),
		registrations: [{ manifest, definitions: CORE_DEFINITIONS, entry }],
		hostServices: () => ({ storage: createMemoryStorage(storage) }),
	});
	kernel.kernelSdk.domainObjects.provide(KernelDataCollection, () => ({
		initialState: { choice: true, allowed: true, installationId: "i", environment: "stable" },
		methods: { setChoice: () => {} },
	}));
	await kernel.start();
	onCleanUp(() => kernel.stop());
	return { kernel, delivered, get: kernel.kernelSdk.domainObjects };
}

/** A managed sign-in held for confirmation; how its DELETE behaves is the caller's. */
function heldManagedAccount(cancel: KiloAccountClient["cancel"]): KiloAccountClient {
	return {
		authStatus: async () => ({ authenticated: false, oauth: true }),
		profile: async () => PROFILE,
		authorize: async () => ({
			url: "https://app.kilo.ai/device?code=ABCD-1234",
			instructions: "Enter code: ABCD-1234",
			attemptID: "attempt-held",
		}),
		callback: (signal) =>
			new Promise<never>((_, reject) => {
				signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
			}),
		confirm: async () => ({
			displayName: "Ada Lovelace",
			account: { email: "ada@example.com", name: "Ada Lovelace" },
			confirmationRequired: false,
		}),
		cancel,
		signOut: async () => {},
		setOrganization: async () => {},
		dispose: async () => {},
	};
}

/** A CLI process that ignores SIGTERM and only leaves when force-killed. */
class StubbornChild extends EventEmitter implements KiloChildProcess {
	readonly stdout = new PassThrough();
	readonly stderr = new PassThrough();
	readonly pid: number;
	exitCode: number | null = null;

	constructor(pid: number) {
		super();
		this.pid = pid;
	}

	kill(signal?: NodeJS.Signals | number): boolean {
		this.exit(0, typeof signal === "string" ? signal : null);
		return true;
	}

	exit(code: number | null, signal: NodeJS.Signals | null = null): void {
		if (this.exitCode !== null) return;
		this.exitCode = code ?? 0;
		this.emit("exit", code, signal);
	}
}

const LISTENING_LINE = "kilo server listening on http://127.0.0.1:4321\n";

const serverFetch = vi.fn<typeof globalThis.fetch>(async (url) =>
	String(url).endsWith("/global/health")
		? Response.json({ healthy: true, version: "9.9.9" })
		: Response.json(true),
);

describe("kilo.core", () => {
	it("activates every area together", async () => {
		const { kernel, get } = await bootCore();

		expect(kernel.pluginState("kilo.core")).toBe("active");
		for (const domainObject of [KiloServer, KiloAccount, KiloTerms, Models, KiloWorkStyle]) {
			expect(get.get(domainObject), domainObject.id).not.toBeNull();
		}
		expect(get.get(KernelFlags)!.lookup(EXTERNAL_AI_APPS_FLAG)).toMatchObject({
			pluginId: "kilo.core",
			value: false,
		});
	});

	it("starts the server once terms are accepted, then signs in, lists models and names the user", async () => {
		const { kernel, get } = await bootCore();
		await kernel.windowShown();
		expect(get.get(KiloServer)!.getState().status).not.toBe("ready");

		await get.get(KiloTerms)!.methods.accept({ version: KILO_TERMS_VERSION });

		await eventually(() => expect(get.get(KiloServer)!.getState().status).toBe("ready"));
		await eventually(() => expect(get.get(KiloAccount)!.getState().signedIn).toBe(true));
		await eventually(() => expect(get.get(Models)!.getState().ready).toBe(true));
		await eventually(() =>
			expect(get.get(KernelIdentity)!.getState().primary).toMatchObject({
				email: "ada@example.com",
				source: "kilo.core/kilo-account",
			}),
		);
	});

	it("sends its declared events through its own telemetry sink", async () => {
		const { kernel, delivered, get } = await bootCore();
		await kernel.windowShown();

		await get.get(KiloTerms)!.methods.accept({ version: KILO_TERMS_VERSION });
		await kernel
			.sdkFor("kilo.core")
			.domainObjects.get(KernelTelemetry)!
			.methods.track({ event: "logged-in" });

		await eventually(() =>
			expect(delivered).toEqual(
				expect.arrayContaining(["Desktop Initialized", "Terms Accepted", "Logged In"]),
			),
		);
	});

	it("gives a held sign-in its exact DELETE before the daemon stops", async () => {
		const cancelled: string[] = [];
		let daemon: FakeServer | undefined;
		const account = heldManagedAccount(async (attemptID) => {
			if (daemon?.status.status !== "ready") {
				throw new Error("The daemon is no longer accepting requests.");
			}
			cancelled.push(attemptID);
		});
		const { kernel, get } = await bootCore({
			account,
			onServer: (server) => (daemon = server),
		});
		await kernel.windowShown();
		await get.get(KiloTerms)!.methods.accept({ version: KILO_TERMS_VERSION });
		await eventually(() => expect(get.get(KiloServer)!.getState().status).toBe("ready"));
		await eventually(() => expect(get.get(KiloAccount)!.getState().connection).toBe("connected"));

		const signingIn = get.get(KiloAccount)!.methods.signIn(undefined);
		await eventually(() =>
			expect(get.get(KiloAccount)!.getState().deviceSignIn.status).toBe("waiting"),
		);

		await kernel.stop();

		expect(cancelled).toEqual(["attempt-held"]);
		expect(daemon?.status.status).toBe("stopped");
		await expect(signingIn).resolves.toEqual({ signedIn: false });
	});

	it("force-kills a daemon that ignores SIGTERM after a stalled sign-in cancel", async () => {
		const signals: NodeJS.Signals[] = [];
		let child: StubbornChild | undefined;
		let manager: KiloServerManager | undefined;
		const { kernel, get } = await bootCore({
			account: heldManagedAccount(() => new Promise<void>(() => {})),
			agent: {
				createServer: (input: ServerInput) => {
					const created = new KiloServerManager({
						installation: {
							executablePath: "/vendor/kilo",
							treeSitterWasmDirectory: "/vendor/tree-sitter",
						},
						...input.directories,
						corsOrigins: input.corsOrigins,
						onStatusChange: input.onStatusChange,
						environment: {},
						platform: "linux",
						allowVersionMismatch: true,
						shutdownTimeoutMs: 50,
						spawn: () => {
							const spawned = new StubbornChild(4100);
							child = spawned;
							queueMicrotask(() => spawned.stdout.write(LISTENING_LINE));
							return spawned;
						},
						fetch: serverFetch,
						signalProcessGroup: (_pid, signal) => {
							signals.push(signal);
							if (signal === "SIGKILL") child?.exit(0, signal);
						},
						logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
					});
					manager = created;
					return created;
				},
			},
		});
		await kernel.windowShown();
		await get.get(KiloTerms)!.methods.accept({ version: KILO_TERMS_VERSION });
		await eventually(() => expect(get.get(KiloServer)!.getState().status).toBe("ready"));
		await eventually(() => expect(get.get(KiloAccount)!.getState().connection).toBe("connected"));

		const signingIn = get.get(KiloAccount)!.methods.signIn(undefined);
		await eventually(() =>
			expect(get.get(KiloAccount)!.getState().deviceSignIn.status).toBe("waiting"),
		);

		// The DELETE stalls for its full 1s bound and the CLI ignores SIGTERM, so the
		// graceful wait (cut to 50ms here) times out and the force-kill ends it.
		const startedAt = Date.now();
		await kernel.stop();

		expect(signals).toEqual(["SIGTERM", "SIGKILL"]);
		expect(manager!.status.status).toBe("stopped");
		expect(Date.now() - startedAt).toBeLessThan(5_000);
		await expect(signingIn).resolves.toEqual({ signedIn: false });
	});

	it("keeps the sign-in cancel, graceful wait and force-kill inside the stop budget", () => {
		// The supervisor abandons a stop at the server service's stopTimeoutMs
		// (7s in plugin.json); the Windows taskkill bound and the reap must fit.
		expect(
			STOP_SIGN_IN_CANCEL_TIMEOUT_MS +
				KILO_SERVER_SHUTDOWN_TIMEOUT_MS +
				TASKKILL_TIMEOUT_MS +
				FORCE_KILL_WAIT_MS,
		).toBeLessThan(7_000);
	});
});
