import { describe, expect, it, vi } from "vitest";

import {
	KernelError,
	definePlugin,
	type DomainObjectProvider,
	type PluginRegistration,
} from "@kilo-desktop/kernel";
import { createMainKernel } from "@kilo-desktop/kernel/main";
import {
	createMemoryStorage,
	createTestHost,
	createTestKernelPair,
	testPlugin,
} from "@kilo-desktop/kernel/testing";

import manifest from "../../../plugin.json";
import {
	AiProviderPoint,
	Chats,
	CORE_DEFINITIONS,
	KiloAccount,
	KiloServer,
	ModelPreferences,
	Models,
	ServerEnv,
	type AccountState,
	type ChatStatus,
	type ServerConnection,
} from "../../contracts";
import { GATEWAY_CATALOG_FRESH_MS } from "./gateway-catalog";
import type { KiloProvider, KiloProviderList } from "./kilo-models-client";
import { activateModels, type ModelsOptions } from "./models";
import { createFakeKiloClient, type FakeKiloClient } from "./test-kilo-client";

const acme = (modelId: string) => ({ aiProviderId: "acme", modelId });
const saved = (modelID: string) => ({ providerID: "acme", modelID });

const anthropic: KiloProvider = {
	id: "anthropic",
	name: "Anthropic",
	source: "api",
	models: { sonnet: { id: "sonnet", name: "Sonnet" } },
};
const kilo: KiloProvider = {
	id: "kilo",
	name: "Kilo Gateway",
	source: "custom",
	models: { "kilo-auto/free": { id: "kilo-auto/free", name: "Auto Free", isFree: true } },
};
const local: KiloProvider = {
	id: "local-server",
	name: "Local Model Server",
	source: "config",
	models: { qwen: { id: "qwen", name: "Qwen" } },
};
const LIST: KiloProviderList = { all: [kilo, anthropic], connected: ["kilo", "anthropic"] };

const SIGNED_OUT: AccountState = {
	connection: "connected",
	signedIn: false,
	profile: null,
	profileError: null,
	signInExpired: false,
	deviceSignIn: { status: "idle" },
	organizationSwitch: { status: "idle" },
	refreshing: false,
	signOutError: null,
	legacyAccount: false,
};

function signedIn(currentOrgId: string | null): AccountState {
	return {
		...SIGNED_OUT,
		signedIn: true,
		profile: {
			profile: { email: "ada@example.com" },
			balance: null,
			kiloPass: null,
			currentOrgId,
		},
	};
}

type ChatsState = Parameters<DomainObjectProvider<typeof Chats>["setState"]>[0];

function chatsState(status: ChatStatus, ready = true): ChatsState {
	return {
		ready,
		declinedSignInTools: [],
		chats: {
			ses_1: {
				id: "ses_1",
				title: "Chat",
				directory: "/w",
				parentId: null,
				workSessionId: null,
				workspaceId: null,
				worktreeBranch: null,
				workspaceFolders: [],
				createdAt: 1,
				updatedAt: 1,
				activity: { status, pendingPermissionIds: [], pendingQuestionIds: [] },
			},
		},
	};
}

interface BootOptions extends Partial<ModelsOptions> {
	readonly storage?: ReturnType<typeof createMemoryStorage>;
	readonly fake?: FakeKiloClient;
	readonly serverStatus?: "stopped" | "ready";
	/** Leaves kilo.core/server unprovided. */
	readonly withoutServer?: boolean;
	readonly account?: AccountState;
	/** Provides kilo.core/chats with this state; without it there are no chats. */
	readonly chats?: ChatsState;
	/** Contributes `local-server` to `kilo.core/ai-provider` from acme.local. */
	readonly localServer?: boolean;
	/** The context windows acme.local's source states. */
	readonly localContextWindows?: Readonly<Record<string, number>>;
	/** The base URL acme.local's source states in its provider entry. */
	readonly localBaseUrl?: string;
	/** Environment acme.local's provider source supplies for its entry's `{env:NAME}` references. */
	readonly localEnv?: Readonly<Record<string, string>>;
	/** Environment acme.env contributes through `kilo.core/server-env`. */
	readonly serverEnv?: Readonly<Record<string, string>>;
	/** Also boots a window's kernel linked to main. */
	readonly withWindow?: boolean;
}

/** kilo.core's models area in a main kernel, with fakes of kilo.core's server and account. */
async function bootModels(options: BootOptions = {}) {
	const fake = options.fake ?? createFakeKiloClient({ list: LIST });
	const storage = options.storage ?? createMemoryStorage("/data/plugins/kilo.core");
	const connections: ServerConnection[] = [];
	let server: DomainObjectProvider<typeof KiloServer> | undefined;
	let account: DomainObjectProvider<typeof KiloAccount> | undefined;
	let chats: DomainObjectProvider<typeof Chats> | undefined;
	const createClient = vi.fn((connection: ServerConnection) => {
		connections.push(connection);
		return fake.client;
	});
	const core: PluginRegistration = {
		manifest,
		definitions: CORE_DEFINITIONS,
		entry: definePlugin({
			async register(sdk) {
				if (!options.withoutServer) {
					server = sdk.domainObjects.provide(KiloServer, () => ({
						initialState: { status: options.serverStatus ?? "ready" },
						methods: {
							connect: () => {
								server!.setState({ status: "ready" });
								return {
									baseUrl: "http://127.0.0.1:4096",
									username: "kilo",
									password: `pw-${connections.length}`,
									version: "7.8.27",
									globalDirectory: "/home",
									gatewayOrigin: "https://api.kilo.ai",
								};
							},
							restart: () => undefined,
							disposeInstance: () => undefined,
							userConfigFile: () => ({ path: "/home/.config/kilo/kilo.json", exists: false }),
						},
					}));
				}
				if (options.account) {
					const initialAccount = options.account;
					account = sdk.domainObjects.provide(KiloAccount, () => ({
						initialState: initialAccount,
						methods: {
							signIn: () => ({ signedIn: true }),
							reconnect: () => ({ signedIn: false }),
							confirmSignIn: () => undefined,
							cancelSignIn: () => undefined,
							selectOrganization: () => ({ switched: false }),
							cancelOrganizationSwitch: () => undefined,
							dismissOrganizationError: () => undefined,
							signOut: () => undefined,
							refresh: () => undefined,
						},
					}));
				}
				if (options.chats) {
					const initialChats = options.chats;
					const unused = () => {
						throw new Error("not used here");
					};
					chats = sdk.domainObjects.provide(Chats, () => ({
						initialState: initialChats,
						methods: {
							create: unused,
							setWorktreeBranch: unused,
							fork: unused,
							chatConfig: unused,
							rename: unused,
							delete: unused,
							prompt: unused,
							abort: unused,
							setArchived: unused,
							permissionRequests: unused,
							replyPermission: unused,
							replyQuestion: unused,
							rejectQuestion: unused,
							declineSignInTools: unused,
							refreshPendingWakeups: unused,
							expirePendingWakeups: unused,
						},
					}));
				}
				await activateModels(sdk, {
					createClient,
					fetch: options.fetch ?? vi.fn<typeof fetch>(),
					emptyListRetryMs: 0,
					...options,
				});
			},
		}),
	};
	const localServer = testPlugin("acme.local", {
		manifest: {
			contributes: {
				extensions: { "kilo.core/ai-provider": [{ id: "local", aiProviderId: "local-server" }] },
			},
		},
		entry: definePlugin({
			register(sdk) {
				const contextWindows = options.localContextWindows;
				const entry = options.localBaseUrl ? { options: { baseURL: options.localBaseUrl } } : {};
				sdk.extensions.implement(AiProviderPoint, "local", {
					read: () =>
						contextWindows || options.localBaseUrl
							? {
									entry,
									...(contextWindows ? { contextWindows } : {}),
									...(options.localEnv ? { env: options.localEnv } : {}),
								}
							: undefined,
				});
			},
		}),
	});
	const serverEnv = testPlugin("acme.env", {
		manifest: {
			contributes: { extensions: { "kilo.core/server-env": [{ id: "env" }] } },
		},
		entry: definePlugin({
			register(sdk) {
				sdk.extensions.implement(ServerEnv, "env", {
					read: () => options.serverEnv ?? {},
				});
			},
		}),
	});
	const registrations = [
		core,
		testPlugin("kilo.shell"),
		testPlugin("acme.other"),
		...(options.localServer ? [localServer] : []),
		...(options.serverEnv ? [serverEnv] : []),
	];
	const hostServices = () => ({ storage, net: { fetch: vi.fn<typeof fetch>() } });
	const pair = options.withWindow
		? await createTestKernelPair({
				main: registrations,
				renderer: [{ manifest, definitions: CORE_DEFINITIONS }],
				mainHostServices: hostServices,
			})
		: undefined;
	const kernel =
		pair?.main ?? createMainKernel({ host: createTestHost(), registrations, hostServices });
	if (!pair) await kernel.start();
	const models = kernel.kernelSdk.domainObjects.get(Models)!;
	const preferences = kernel.kernelSdk.domainObjects.get(ModelPreferences)!;
	const asPlugin = (pluginId: string) => kernel.sdkFor(pluginId).domainObjects.get(Models)!;
	return {
		kernel,
		/** A window's kernel, with `withWindow`. */
		window: pair?.renderer,
		fake,
		storage,
		models,
		preferences,
		asShell: asPlugin("kilo.shell"),
		asOther: asPlugin("acme.other"),
		connections,
		setServerStatus: (status: "stopped" | "starting" | "ready") => server!.setState({ status }),
		setAccount: (state: AccountState) => account!.setState(state),
		setChats: (state: ChatsState) => chats!.setState(state),
		/** Resolves once the models were read `count` times in total. */
		readsSettled: (count: number) =>
			vi.waitFor(() => {
				expect(fake.calls.list).toBe(count);
			}),
	};
}

describe("model preferences", () => {
	it("remembers new-chat choices, recent models and favourites across restarts", async () => {
		const storage = createMemoryStorage("/data/plugins/kilo.core");
		const { preferences } = await bootModels({ storage });

		await preferences.methods.remember({ agent: "code", model: acme("fast"), variant: "high" });
		await preferences.methods.recordRecent(acme("deep"));
		await preferences.methods.recordRecent(acme("fast"));
		await preferences.methods.setFavorite({ ...acme("deep"), favorite: true });
		await preferences.methods.setFavorite({ ...acme("fast"), favorite: true });
		await preferences.methods.setFavorite({ ...acme("deep"), favorite: false });
		await preferences.methods.setAutoFreeModels({ enabled: false });

		const restarted = await bootModels({ storage });
		expect(restarted.preferences.getState()).toEqual({
			byAgent: { code: acme("fast") },
			preferred: { ...acme("fast"), variant: "high" },
			variants: { "code/acme/fast": "high" },
			recent: [acme("fast"), acme("deep")],
			favorites: [acme("fast")],
			autoFreeModels: false,
		});
	});

	it("keeps the five most recent models", async () => {
		const { preferences } = await bootModels();
		for (const id of ["a", "b", "c", "d", "e", "f"]) {
			await preferences.methods.recordRecent(acme(id));
		}
		expect(preferences.getState().recent.map((model) => model.modelId)).toEqual([
			"f",
			"e",
			"d",
			"c",
			"b",
		]);
	});

	it("adopts origin's preferences once", async () => {
		const storage = createMemoryStorage("/data/plugins/kilo.core");
		const origin = vi.fn(async () => ({
			modelSelections: { plan: saved("deep"), broken: { providerID: "" } },
			preferred: { ...saved("deep"), variant: "low" },
			variantSelections: { "plan/acme/deep": "low", bad: 3 },
			recentModels: [saved("deep"), saved("deep"), "nope"],
			autoFreeModelsEnabled: false,
		}));
		const { preferences } = await bootModels({ storage, savedPreferences: { origin } });

		expect(preferences.getState()).toEqual({
			byAgent: { plan: acme("deep") },
			preferred: { ...acme("deep"), variant: "low" },
			variants: { "plan/acme/deep": "low" },
			recent: [acme("deep")],
			favorites: [],
			autoFreeModels: false,
		});
		await preferences.methods.recordRecent(acme("fast"));
		await bootModels({ storage, savedPreferences: { origin } });
		expect(origin).toHaveBeenCalledTimes(1);
	});

	it("adopts kilo.chat's preferences and favourites, without origin's when kilo.chat already had them", async () => {
		const origin = vi.fn(async () => ({ recentModels: [saved("origin")] }));
		const { preferences } = await bootModels({
			savedPreferences: {
				kiloChat: async () => ({
					modelSelections: { code: saved("fast") },
					variantSelections: { "code/acme/fast": "high" },
					recentModels: [saved("fast")],
					favorites: [saved("fast"), saved("fast"), saved("deep")],
					autoFreeModelsEnabled: false,
					importedFromOrigin: true,
					importedOriginFavorites: true,
				}),
				origin,
			},
		});

		expect(preferences.getState()).toEqual({
			byAgent: { code: acme("fast") },
			variants: { "code/acme/fast": "high" },
			recent: [acme("fast")],
			favorites: [acme("fast"), acme("deep")],
			autoFreeModels: false,
		});
		expect(origin).not.toHaveBeenCalled();
	});

	it("adopts origin's beneath kilo.chat's when kilo.chat never read origin's", async () => {
		const { preferences } = await bootModels({
			savedPreferences: {
				kiloChat: async () => ({
					modelSelections: { code: saved("fast") },
					recentModels: [saved("fast")],
					autoFreeModelsEnabled: true,
				}),
				origin: async () => ({
					modelSelections: { code: saved("old"), plan: saved("deep") },
					recentModels: [saved("deep")],
					autoFreeModelsEnabled: false,
				}),
			},
		});

		expect(preferences.getState()).toMatchObject({
			byAgent: { code: acme("fast"), plan: acme("deep") },
			recent: [acme("fast"), acme("deep")],
			autoFreeModels: false,
		});
	});

	it("starts empty when the predecessors have none or their files can't be read", async () => {
		const none = await bootModels({
			savedPreferences: { kiloChat: async () => null, origin: async () => null },
		});
		const broken = await bootModels({
			savedPreferences: {
				origin: async () => {
					throw new Error("corrupt");
				},
			},
		});
		for (const { preferences } of [none, broken]) {
			expect(preferences.getState()).toEqual({
				byAgent: {},
				variants: {},
				recent: [],
				favorites: [],
				autoFreeModels: true,
			});
		}
	});

	it("tries the predecessors again next launch when they can't be read", async () => {
		const storage = createMemoryStorage("/data/plugins/kilo.core");
		await bootModels({
			storage,
			savedPreferences: {
				kiloChat: async () => {
					throw new Error("EBUSY");
				},
			},
		});

		const { preferences } = await bootModels({
			storage,
			savedPreferences: { kiloChat: async () => ({ recentModels: [saved("deep")] }) },
		});

		expect(preferences.getState().recent).toEqual([acme("deep")]);
	});

	it("keeps choices made here when origin's preferences are read a launch later", async () => {
		const storage = createMemoryStorage("/data/plugins/kilo.core");
		const first = await bootModels({
			storage,
			savedPreferences: {
				origin: async () => {
					throw new Error("EBUSY");
				},
			},
		});
		await first.preferences.methods.remember({ agent: "code", model: acme("fast") });
		await first.preferences.methods.setAutoFreeModels({ enabled: false });

		const { preferences } = await bootModels({
			storage,
			savedPreferences: {
				origin: async () => ({
					modelSelections: { code: saved("deep"), plan: saved("deep") },
					preferred: { ...saved("deep"), variant: "low" },
					variantSelections: { "code/acme/fast": "low", "plan/acme/deep": "low" },
					recentModels: [saved("deep"), saved("fast")],
					autoFreeModelsEnabled: true,
				}),
			},
		});

		expect(preferences.getState()).toEqual({
			byAgent: { code: acme("fast"), plan: acme("deep") },
			preferred: { ...acme("fast"), variant: "" },
			variants: { "code/acme/fast": "", "plan/acme/deep": "low" },
			recent: [acme("fast"), acme("deep")],
			favorites: [],
			autoFreeModels: false,
		});
	});
});

describe("gateway catalog", () => {
	function gatewayFetch() {
		return vi.fn<typeof globalThis.fetch>(async (input) => {
			const url = String(input instanceof Request ? input.url : input);
			return url.includes("stats")
				? Response.json([])
				: Response.json({ data: [{ id: "openai/gpt-5", context_length: 128_000 }] });
		});
	}

	it("reads the catalog once for every window while it is fresh", async () => {
		let now = 1_000;
		const fetch = gatewayFetch();
		const { models } = await bootModels({ fetch, now: () => now });

		await Promise.all([
			models.methods.refreshGatewayCatalog(undefined),
			models.methods.refreshGatewayCatalog(undefined),
		]);
		const calls = fetch.mock.calls.length;
		expect(models.getState().gatewayCatalog).toEqual({
			details: [{ modelId: "openai/gpt-5", contextWindow: 128_000 }],
			fetchedAt: 1_000,
		});

		await models.methods.refreshGatewayCatalog(undefined);
		expect(fetch.mock.calls.length).toBe(calls);

		now += GATEWAY_CATALOG_FRESH_MS;
		await models.methods.refreshGatewayCatalog(undefined);
		expect(fetch.mock.calls.length).toBeGreaterThan(calls);
	});

	it("keeps the last catalog when a read fails", async () => {
		const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response("down", { status: 503 }));
		const { models } = await bootModels({ fetch });

		await expect(models.methods.refreshGatewayCatalog(undefined)).rejects.toMatchObject({
			code: "UNAVAILABLE",
		});
		expect(models.getState().gatewayCatalog).toEqual({ details: [], fetchedAt: null });
	});
});

describe("AI providers and models", () => {
	it("reads the AI providers and their models once the server is ready", async () => {
		const { models, readsSettled, connections } = await bootModels();
		await readsSettled(1);

		await vi.waitFor(() => expect(models.getState().ready).toBe(true));
		const state = models.getState();
		expect(Object.keys(state.models)).toEqual(["kilo/kilo-auto/free", "anthropic/sonnet"]);
		expect(state.aiProviders.kilo).toMatchObject({ source: "kilo", connected: true });
		expect(models.lookup("anthropic/sonnet")).toMatchObject({ name: "Sonnet", free: false });
		expect(connections[0]).toMatchObject({ baseUrl: "http://127.0.0.1:4096", username: "kilo" });
	});

	it("waits for the server instead of starting it, and reads when it becomes ready", async () => {
		const { models, fake, setServerStatus, readsSettled } = await bootModels({
			serverStatus: "stopped",
		});
		expect(fake.calls.list).toBe(0);
		expect(models.getState().ready).toBe(false);

		setServerStatus("starting");
		setServerStatus("ready");
		await readsSettled(1);
		await vi.waitFor(() => expect(models.getState().ready).toBe(true));

		setServerStatus("ready");
		setServerStatus("stopped");
		setServerStatus("ready");
		await readsSettled(2);
	});

	it("reads again on refresh, starting the server if needed", async () => {
		const { models, fake } = await bootModels({ serverStatus: "stopped" });
		fake.list = { all: [anthropic], connected: ["anthropic"] };

		await models.methods.refresh(undefined);

		expect(fake.calls.list).toBe(1);
		expect(Object.keys(models.getState().models)).toEqual(["anthropic/sonnet"]);
	});

	it("runs one more read for refreshes that come during a read", async () => {
		const { models, fake, readsSettled } = await bootModels();
		await readsSettled(1);
		let open!: () => void;
		fake.listGate = new Promise((resolve) => (open = resolve));

		const first = models.methods.refresh(undefined);
		const second = models.methods.refresh(undefined);
		const third = models.methods.refresh(undefined);
		fake.list = { all: [anthropic], connected: ["anthropic"] };
		open();
		await Promise.all([first, second, third]);

		expect(fake.calls.list).toBe(3);
		expect(Object.keys(models.getState().models)).toEqual(["anthropic/sonnet"]);
	});

	it("keeps the last AI providers when a read fails", async () => {
		const { models, fake, readsSettled } = await bootModels();
		await readsSettled(1);
		await vi.waitFor(() => expect(models.getState().ready).toBe(true));
		fake.listError = new Error("connection refused");

		await expect(models.methods.refresh(undefined)).rejects.toThrow();
		expect(Object.keys(models.getState().models)).toHaveLength(2);
	});

	it("reads an empty list again before believing it", async () => {
		const fake = createFakeKiloClient({ list: { all: [], connected: [] } });
		const { models, readsSettled } = await bootModels({ fake });
		await readsSettled(1);
		expect(models.getState().ready).toBe(false);

		fake.list = LIST;
		await readsSettled(2);
		await vi.waitFor(() => expect(models.getState().ready).toBe(true));
	});

	it("is ready with no AI providers when the list stays empty", async () => {
		const fake = createFakeKiloClient({ list: { all: [], connected: [] } });
		const { models } = await bootModels({ fake });

		await vi.waitFor(() => expect(models.getState().ready).toBe(true));
		expect(fake.calls.list).toBe(6);
	});

	it("can't refresh without the server", async () => {
		const { models, fake } = await bootModels({ withoutServer: true });
		await expect(models.methods.refresh(undefined)).rejects.toMatchObject({ code: "UNAVAILABLE" });
		expect(fake.calls.list).toBe(0);
	});

	it("reads again when the account signs in, out or changes organisation", async () => {
		const { setAccount, readsSettled, fake } = await bootModels({ account: SIGNED_OUT });
		await readsSettled(1);

		setAccount({ ...signedIn(null), profile: null });
		await readsSettled(2);
		setAccount(signedIn("org-1"));
		await readsSettled(3);
		setAccount({ ...signedIn("org-1"), refreshing: true });
		setAccount({ ...signedIn("org-1"), profile: null });
		setAccount(signedIn("org-1"));
		setAccount(SIGNED_OUT);
		await readsSettled(4);
		expect(fake.calls.list).toBe(4);
	});

	it("says its lists are the previous account's until they are read for a new account", async () => {
		const { models, fake, setAccount, readsSettled } = await bootModels({ account: SIGNED_OUT });
		await readsSettled(1);
		await vi.waitFor(() => expect(models.getState().ready).toBe(true));
		expect(models.getState().followingAccount).toBe(false);
		let open!: () => void;
		fake.listGate = new Promise((resolve) => (open = resolve));

		setAccount(signedIn("org-1"));

		// Before the account's change reaches anyone else, so no window sees it without this.
		expect(models.getState().followingAccount).toBe(true);
		fake.list = { all: [anthropic], connected: ["anthropic"] };
		open();
		await vi.waitFor(() => expect(models.getState().followingAccount).toBe(false));
		expect(Object.keys(models.getState().models)).toEqual(["anthropic/sonnet"]);
	});

	it("reaches a window as following the account before the account's change does", async () => {
		const { window, fake, setAccount, readsSettled } = await bootModels({
			account: SIGNED_OUT,
			withWindow: true,
		});
		await readsSettled(1);
		fake.listGate = new Promise(() => {});
		const account = window!.kernelSdk.domainObjects.get(KiloAccount)!;
		const windowModels = window!.kernelSdk.domainObjects.get(Models)!;
		await vi.waitFor(() => expect(windowModels.getState().ready).toBe(true));
		const seenWhenSignedIn: boolean[] = [];
		account.subscribe((state) => {
			if (state.signedIn) seenWhenSignedIn.push(windowModels.getState().followingAccount);
		});

		setAccount(signedIn("org-1"));

		await vi.waitFor(() => expect(seenWhenSignedIn).toEqual([true]));
	});

	it("keeps following the account while the server it waits for isn't ready", async () => {
		const { models, setAccount, setServerStatus, readsSettled } = await bootModels({
			account: SIGNED_OUT,
		});
		await readsSettled(1);
		setServerStatus("stopped");

		setAccount(signedIn("org-1"));
		expect(models.getState().followingAccount).toBe(true);

		setServerStatus("ready");
		await readsSettled(2);
		await vi.waitFor(() => expect(models.getState().followingAccount).toBe(false));
	});

	it("keeps following the account while reading for it fails, until a read lands", async () => {
		const { models, fake, setAccount, readsSettled } = await bootModels({ account: SIGNED_OUT });
		await readsSettled(1);
		fake.listError = new Error("connection refused");

		setAccount(signedIn("org-1"));
		await readsSettled(2);
		expect(models.getState().followingAccount).toBe(true);

		delete fake.listError;
		await models.methods.refresh(undefined);
		expect(models.getState().followingAccount).toBe(false);
	});

	it("keeps following the account when it changes again during a read", async () => {
		const { models, fake, setAccount, readsSettled } = await bootModels({ account: SIGNED_OUT });
		await readsSettled(1);
		let open!: () => void;
		fake.listGate = new Promise((resolve) => (open = resolve));
		setAccount(signedIn("org-1"));
		await readsSettled(2);
		let openSecond!: () => void;
		const second = new Promise<void>((resolve) => (openSecond = resolve));

		setAccount(signedIn("org-2"));
		fake.listGate = second;
		open();
		await readsSettled(3);
		expect(models.getState().followingAccount).toBe(true);

		openSecond();
		await vi.waitFor(() => expect(models.getState().followingAccount).toBe(false));
	});

	it("re-reads models when accountVersion changes without changing signedIn or organizationId", async () => {
		const base = signedIn("org-1");
		const { models, setAccount, readsSettled } = await bootModels({
			account: { ...base, profile: { ...base.profile!, accountVersion: "v-1" } },
		});
		await readsSettled(1);

		setAccount({ ...base, profile: { ...base.profile!, accountVersion: "v-2" } });
		await readsSettled(2);
		await vi.waitFor(() => expect(models.getState().followingAccount).toBe(false));
	});

	it("marks plugin-contributed AI providers and follows contribution changes", async () => {
		const fake = createFakeKiloClient({
			list: { all: [kilo, local], connected: ["kilo", "local-server"] },
		});
		const { kernel, models, readsSettled } = await bootModels({ fake, localServer: true });
		// The first read precedes acme.local's activation; its implementation is a change.
		await readsSettled(2);
		await vi.waitFor(() =>
			expect(models.getState().aiProviders["local-server"]).toMatchObject({
				source: "plugin",
				canDisconnect: false,
			}),
		);
		expect(models.lookup("local-server/qwen")).toMatchObject({ name: "Qwen" });

		const added = kernel.sdkFor("acme.local").extensions.add(
			AiProviderPoint,
			{ id: "other", aiProviderId: "other-local" },
			{
				read: () => undefined,
			},
		);
		await readsSettled(3);
		added.remove();
		await readsSettled(4);
	});

	it("shows the context window a contributed AI provider states when Kilo lists none", async () => {
		const fake = createFakeKiloClient({
			list: { all: [kilo, local], connected: ["kilo", "local-server"] },
		});
		const { models } = await bootModels({
			fake,
			localServer: true,
			localContextWindows: { qwen: 32_768 },
		});

		await vi.waitFor(() =>
			expect(models.lookup("local-server/qwen")).toMatchObject({ contextWindow: 32_768 }),
		);
	});

	it("classifies a contributed local model server's endpoint even when it is only connected", async () => {
		const fake = createFakeKiloClient({
			list: { all: [kilo], connected: ["kilo", "local-server"] },
		});
		const { models } = await bootModels({
			fake,
			localServer: true,
			localBaseUrl: "http://127.0.0.1:5555/v1",
		});

		await vi.waitFor(() =>
			expect(models.getState().aiProviders["local-server"]).toMatchObject({ local: "machine" }),
		);
	});

	it("resolves a contributed provider's base URL against its own contributed env", async () => {
		const fake = createFakeKiloClient({
			list: { all: [kilo], connected: ["kilo", "local-server"] },
		});
		const { models } = await bootModels({
			fake,
			localServer: true,
			localBaseUrl: "http://{env:LOCAL_HOST}/v1",
			localEnv: { LOCAL_HOST: "127.0.0.1:5555" },
		});

		await vi.waitFor(() =>
			expect(models.getState().aiProviders["local-server"]).toMatchObject({ local: "machine" }),
		);
	});

	it("resolves base URLs against environment contributed for the Kilo server", async () => {
		const fake = createFakeKiloClient({
			list: { all: [kilo], connected: ["kilo", "local-server"] },
			config: {
				provider: {
					lanbox: {
						npm: "@ai-sdk/openai-compatible",
						options: { baseURL: "http://{env:LAN_HOST}/v1" },
					},
				},
			},
		});
		const { models } = await bootModels({
			fake,
			localServer: true,
			serverEnv: { LAN_HOST: "192.168.1.20:8000" },
			env: {},
		});

		await vi.waitFor(() =>
			expect(models.getState().aiProviders.lanbox).toMatchObject({ local: "lan" }),
		);
		expect(models.getState().aiProviders["local-server"]).not.toHaveProperty("local");
	});

	it("ignores reserved contributed env keys and scrubbed inherited vars", async () => {
		const fake = createFakeKiloClient({
			list: { all: [kilo], connected: ["kilo", "local-server"] },
			config: {
				provider: {
					inherited: {
						npm: "@ai-sdk/openai-compatible",
						options: { baseURL: "http://{env:KILO_API_KEY}/v1" },
					},
				},
			},
		});
		const { models } = await bootModels({
			fake,
			localServer: true,
			localBaseUrl: "http://{env:PATH}/v1",
			localEnv: { PATH: "127.0.0.1:5555" },
			env: { KILO_API_KEY: "127.0.0.1:5555" },
		});
		await models.methods.refresh(undefined);

		expect(models.getState().aiProviders["local-server"]).toMatchObject({ source: "plugin" });
		expect(models.getState().aiProviders["local-server"]).not.toHaveProperty("local");
		expect(models.getState().aiProviders.inherited).not.toHaveProperty("local");
	});

	it("resolves matching contributed env values but leaves conflicting ones unclassified", async () => {
		const fake = createFakeKiloClient({
			list: { all: [kilo], connected: ["kilo", "local-server"] },
		});
		const resolved = await bootModels({
			fake,
			localServer: true,
			localBaseUrl: "http://{env:SHARED_HOST}/v1",
			localEnv: { SHARED_HOST: "127.0.0.1:5555" },
			serverEnv: { SHARED_HOST: "127.0.0.1:5555" },
			env: {},
		});
		await resolved.models.methods.refresh(undefined);
		expect(resolved.models.getState().aiProviders["local-server"]).toMatchObject({
			local: "machine",
		});

		const conflicting = await bootModels({
			fake,
			localServer: true,
			localBaseUrl: "http://{env:SHARED_HOST}/v1",
			localEnv: { SHARED_HOST: "127.0.0.1:5555" },
			serverEnv: { SHARED_HOST: "192.168.1.20:8000" },
			env: {},
		});
		await conflicting.models.methods.refresh(undefined);
		expect(conflicting.models.getState().aiProviders["local-server"]).toMatchObject({
			source: "plugin",
		});
		expect(conflicting.models.getState().aiProviders["local-server"]).not.toHaveProperty("local");
	});

	it("classifies a saved custom provider from its configured base URL", async () => {
		const fake = createFakeKiloClient({
			config: {
				provider: {
					lmstudio: {
						npm: "@ai-sdk/openai-compatible",
						options: { baseURL: "http://127.0.0.1:1234/v1" },
					},
				},
			},
		});
		const { models } = await bootModels({ fake });

		await vi.waitFor(() =>
			expect(models.getState().aiProviders.lmstudio).toMatchObject({
				source: "custom",
				connected: false,
				local: "machine",
			}),
		);
	});
});

describe("AI provider mutations", () => {
	it("connects and disconnects an AI provider, disposing the server and reading again", async () => {
		const { asShell, fake, readsSettled, models } = await bootModels();
		await readsSettled(1);

		fake.list = {
			all: [kilo, anthropic, { ...anthropic, id: "openai", name: "OpenAI" }],
			connected: ["kilo", "anthropic", "openai"],
		};
		await asShell.methods.connectAiProvider({ aiProviderId: "openai", apiKey: " sk-o " });
		expect(fake.calls.set).toEqual([{ aiProviderId: "openai", key: "sk-o" }]);
		expect(fake.calls.dispose).toBe(1);
		expect(models.getState().aiProviders.openai).toMatchObject({ connected: true });

		await asShell.methods.disconnectAiProvider({ aiProviderId: "openai" });
		expect(fake.calls.remove).toEqual(["openai"]);
		expect(fake.calls.dispose).toBe(2);
		expect(fake.calls.list).toBe(3);
	});

	it("saves a custom AI provider and reads it back for editing", async () => {
		const { asShell, models, fake, readsSettled } = await bootModels();
		await readsSettled(1);

		await models.methods.saveCustomAiProvider({
			aiProviderId: "vllm",
			name: "vLLM",
			baseUrl: "http://127.0.0.1:8000/v1",
			apiKey: "sk-v",
			models: [{ modelId: "llama", name: "Llama", attachments: true, contextWindow: 32_000 }],
		});
		expect(fake.config.provider?.vllm).toEqual({
			npm: "@ai-sdk/openai-compatible",
			name: "vLLM",
			options: { baseURL: "http://127.0.0.1:8000/v1" },
			models: {
				llama: {
					name: "Llama",
					modalities: { input: ["text", "image"], output: ["text"] },
					limit: { context: 32_000, output: 6_400 },
				},
			},
		});
		expect(models.getState().aiProviders.vllm).toMatchObject({ source: "custom" });

		await expect(asShell.methods.customAiProvider({ aiProviderId: "vllm" })).resolves.toEqual({
			aiProviderId: "vllm",
			name: "vLLM",
			baseUrl: "http://127.0.0.1:8000/v1",
			apiFormat: "openai-compatible",
			models: [{ modelId: "llama", name: "Llama", attachments: true, contextWindow: 32_000 }],
		});
	});

	it("refuses a custom AI provider that would replace another AI provider", async () => {
		const { asShell, readsSettled, models } = await bootModels();
		await readsSettled(1);
		await vi.waitFor(() => expect(models.getState().ready).toBe(true));

		await expect(
			asShell.methods.saveCustomAiProvider({
				aiProviderId: "anthropic",
				name: "Mine",
				baseUrl: "https://example.com/v1",
				models: [{ modelId: "m", name: "M" }],
			}),
		).rejects.toMatchObject({ code: "CONFLICT" });
	});

	it("refuses to change Kilo's gateway or a plugin's AI provider", async () => {
		const { asShell, fake } = await bootModels({ localServer: true });

		await expect(
			asShell.methods.connectAiProvider({ aiProviderId: "kilo", apiKey: "k" }),
		).rejects.toMatchObject({ code: "BUSINESS" });
		await expect(
			asShell.methods.disconnectAiProvider({ aiProviderId: "local-server" }),
		).rejects.toMatchObject({ code: "BUSINESS" });
		expect(fake.calls.order).toEqual([]);
	});

	it("still succeeds when reading the AI providers after a change fails", async () => {
		const { asShell, fake, readsSettled } = await bootModels();
		await readsSettled(1);
		fake.listError = new Error("offline");

		await expect(
			asShell.methods.connectAiProvider({ aiProviderId: "openai", apiKey: "sk" }),
		).resolves.toBeUndefined();
		expect(fake.calls.set).toHaveLength(1);
	});

	it("refuses credential methods to other plugins", async () => {
		const { asOther, fake } = await bootModels();
		const custom = {
			aiProviderId: "vllm",
			name: "vLLM",
			baseUrl: "http://127.0.0.1:8000/v1",
			models: [{ modelId: "llama", name: "Llama" }],
		};

		for (const call of [
			() => asOther.methods.connectAiProvider({ aiProviderId: "openai", apiKey: "sk" }),
			() => asOther.methods.authorizeAiProviderOAuth({ aiProviderId: "openai", method: 0 }),
			() => asOther.methods.completeAiProviderOAuth({ aiProviderId: "openai", method: 0 }),
			() => asOther.methods.cancelAiProviderOAuth({ aiProviderId: "openai" }),
			() => asOther.methods.disconnectAiProvider({ aiProviderId: "openai" }),
			() => asOther.methods.saveCustomAiProvider(custom),
			() => asOther.methods.customAiProvider({ aiProviderId: "vllm" }),
			() => asOther.methods.presentEnv({ names: ["HOME"] }),
			() => asOther.methods.listCustomModels({ baseUrl: "http://127.0.0.1:8080/v1" }),
			() =>
				asOther.methods.detectCustomModelContext({
					baseUrl: "http://127.0.0.1:8080/v1",
					modelIds: ["m"],
				}),
		]) {
			await expect(call()).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
		}
		expect(fake.calls.order).toEqual([]);
	});

	it("connects a provider with trimmed metadata and runs OAuth authorize, complete, and cancel", async () => {
		const { asShell, fake, readsSettled, models } = await bootModels();
		await readsSettled(1);

		await asShell.methods.connectAiProvider({
			aiProviderId: "azure",
			apiKey: " sk-az ",
			metadata: { resourceName: " my-res ", empty: "   " },
		});
		expect(fake.calls.set).toEqual([
			{ aiProviderId: "azure", key: "sk-az", metadata: { resourceName: "my-res" } },
		]);

		fake.authMethods = {
			openai: [
				{ type: "oauth", label: "ChatGPT Pro/Plus (browser)" },
				{ type: "api", label: "Manually enter API Key" },
			],
		};
		const auth = await asShell.methods.authorizeAiProviderOAuth({
			aiProviderId: "openai",
			method: 0,
			inputs: { deploymentType: " github.com " },
		});
		expect(auth).toEqual(fake.oauthAuthorization);
		expect(fake.calls.oauthAuthorize).toEqual([
			{ aiProviderId: "openai", method: 0, inputs: { deploymentType: "github.com" } },
		]);

		fake.list = {
			all: [kilo, anthropic, { id: "openai", name: "OpenAI", source: "custom", models: {} }],
			connected: ["kilo", "anthropic", "openai"],
		};
		await asShell.methods.completeAiProviderOAuth({
			aiProviderId: "openai",
			method: 0,
			code: " abc123 ",
		});
		expect(fake.calls.oauthComplete).toEqual([
			{ aiProviderId: "openai", method: 0, code: "abc123" },
		]);
		expect(models.getState().aiProviders.openai).toMatchObject({
			connected: true,
			source: "oauth",
			canDisconnect: true,
		});

		fake.oauthCompleteGate = new Promise<void>(() => undefined);
		const pending = asShell.methods.completeAiProviderOAuth({ aiProviderId: "openai", method: 0 });
		await vi.waitFor(() => expect(fake.calls.oauthComplete).toHaveLength(2));
		await asShell.methods.cancelAiProviderOAuth({ aiProviderId: "openai" });
		await expect(pending).rejects.toMatchObject({
			code: "BUSINESS",
			message: "Authorization cancelled.",
		});
	});

	it("surfaces server OAuth error messages as BUSINESS errors across the kernel boundary", async () => {
		const { asShell, fake, readsSettled } = await bootModels();
		await readsSettled(1);

		fake.oauthAuthorizeError = new Error("Enterprise hostname is invalid.");
		await expect(
			asShell.methods.authorizeAiProviderOAuth({ aiProviderId: "github-copilot", method: 0 }),
		).rejects.toMatchObject({
			code: "BUSINESS",
			message: "Enterprise hostname is invalid.",
		});
		delete fake.oauthAuthorizeError;

		fake.oauthCompleteError = new Error("Invalid authorization code.");
		await expect(
			asShell.methods.completeAiProviderOAuth({
				aiProviderId: "github-copilot",
				method: 0,
				code: "bad",
			}),
		).rejects.toMatchObject({
			code: "BUSINESS",
			message: "Invalid authorization code.",
		});
	});

	it("says which environment variables are set", async () => {
		const { asShell } = await bootModels({ env: { AWS_PROFILE: "default", AWS_REGION: " " } });
		await expect(
			asShell.methods.presentEnv({ names: ["AWS_REGION", "AWS_PROFILE", "GROQ_API_KEY"] }),
		).resolves.toEqual({ names: ["AWS_PROFILE"] });
	});
});

describe("custom AI providers' context limits", () => {
	const LLAMA_URL = "http://127.0.0.1:8080/v1";

	/** A llama.cpp server whose context size the test can change; null while it is down. */
	function llamaServer(initial: number | null) {
		const server = { context: initial };
		const fetch = vi.fn<typeof globalThis.fetch>(async () => {
			if (server.context === null) throw new TypeError("fetch failed");
			return Response.json({ default_generation_settings: { n_ctx: server.context } });
		});
		return Object.assign(server, { fetch });
	}

	const entry = (limit?: { context: number; output: number }) => ({
		npm: "@ai-sdk/openai-compatible",
		name: "Llama",
		options: { baseURL: LLAMA_URL },
		models: { qwen: { name: "Qwen", ...(limit ? { limit } : {}) } },
	});
	const provider = (
		model: {
			contextWindow?: number;
			detectedContextWindow?: number;
			maxOutputTokens?: number;
		} = {},
	) => ({
		aiProviderId: "llama",
		name: "Llama",
		baseUrl: LLAMA_URL,
		models: [{ modelId: "qwen", name: "Qwen", ...model }],
	});
	const llama: KiloProvider = {
		id: "llama",
		name: "Llama",
		source: "config",
		key: "sk-stored",
		models: { qwen: { id: "qwen", name: "Qwen" } },
	};
	const listed = { all: [kilo, llama], connected: ["kilo", "llama"] };
	const fakeWith = (saved?: ReturnType<typeof entry>) =>
		createFakeKiloClient({
			list: listed,
			...(saved ? { config: { provider: { llama: saved } } } : {}),
		});
	const savedLimit = (fake: FakeKiloClient) =>
		(fake.config.provider?.llama as ReturnType<typeof entry> | undefined)?.models.qwen;
	const authorizations = (fetch: ReturnType<typeof llamaServer>["fetch"]) =>
		fetch.mock.calls.map(([, init]) => new Headers(init?.headers).get("authorization"));

	it("fills in a missing limit from the server, with the stored key", async () => {
		const server = llamaServer(65_536);
		const fake = fakeWith(entry());
		await bootModels({ fake, fetch: server.fetch });

		await vi.waitFor(() =>
			expect(savedLimit(fake)).toEqual({
				name: "Qwen",
				limit: { context: 65_536, output: 13_107 },
			}),
		);
		expect(authorizations(server.fetch)).toEqual(["Bearer sk-stored"]);
		// Only the limit is written, so `{env:…}` headers stay as they are.
		expect(fake.calls.update).toEqual([
			{ provider: { llama: { models: { qwen: { limit: { context: 65_536, output: 13_107 } } } } } },
		]);
	});

	it("follows the server when it restarts with another size, writing only changes", async () => {
		const server = llamaServer(65_536);
		const fake = fakeWith(entry());
		const { models, storage } = await bootModels({ fake, fetch: server.fetch });
		await vi.waitFor(() => expect(savedLimit(fake)?.limit?.context).toBe(65_536));
		await vi.waitFor(() => expect(fake.calls.list).toBe(2));

		await models.methods.refresh(undefined);
		await vi.waitFor(() => expect(server.fetch).toHaveBeenCalledTimes(2));
		expect(fake.calls.update).toHaveLength(1);

		// Also after a restart of the app: which limits were detected is remembered.
		server.context = 32_768;
		await bootModels({ fake, fetch: server.fetch, storage });
		await vi.waitFor(() =>
			expect(savedLimit(fake)?.limit).toEqual({ context: 32_768, output: 6_553 }),
		);
	});

	it("keeps a max output a person set, even one equal to what Kilo would reserve", async () => {
		const server = llamaServer(160_000);
		const { asShell, models, fake } = await bootModels({ fetch: server.fetch });
		await asShell.methods.saveCustomAiProvider(
			provider({
				contextWindow: 160_000,
				detectedContextWindow: 160_000,
				maxOutputTokens: 32_000,
			}),
		);
		const saved = await asShell.methods.customAiProvider({ aiProviderId: "llama" });
		expect(saved?.models[0]).toMatchObject({ contextWindow: 160_000, maxOutputTokens: 32_000 });

		server.context = 131_072;
		await models.methods.refresh(undefined);

		await vi.waitFor(() =>
			expect(savedLimit(fake)?.limit).toEqual({ context: 131_072, output: 32_000 }),
		);
	});

	it("shows no max output for one Kilo reserved, until a person sets it", async () => {
		const server = llamaServer(65_536);
		const { asShell, fake } = await bootModels({ fake: fakeWith(entry()), fetch: server.fetch });
		const shown = async () =>
			(await asShell.methods.customAiProvider({ aiProviderId: "llama" }))?.models[0];
		await vi.waitFor(async () =>
			expect(await shown()).toMatchObject({ detectedContextWindow: 65_536 }),
		);
		expect(savedLimit(fake)?.limit?.output).toBe(13_107);
		expect(await shown()).not.toHaveProperty("maxOutputTokens");

		await asShell.methods.saveCustomAiProvider(
			provider({ contextWindow: 65_536, maxOutputTokens: 13_107 }),
		);
		expect(await shown()).toMatchObject({ maxOutputTokens: 13_107 });

		await asShell.methods.saveCustomAiProvider(provider({ contextWindow: 65_536 }));
		expect(await shown()).not.toHaveProperty("maxOutputTokens");
	});

	it("reserves an output for a context saved without one, leaving the context a person's", async () => {
		const server = llamaServer(null);
		const fake = fakeWith(entry({ context: 65_536, output: 0 }));
		const { models, asShell } = await bootModels({ fake, fetch: server.fetch });

		await vi.waitFor(() =>
			expect(savedLimit(fake)?.limit).toEqual({ context: 65_536, output: 13_107 }),
		);
		await vi.waitFor(async () => {
			const shown = await asShell.methods.customAiProvider({ aiProviderId: "llama" });
			expect(shown?.models[0]).toEqual({ modelId: "qwen", name: "Qwen", contextWindow: 65_536 });
		});

		// Its context isn't followed, and there is nothing left to repair.
		server.context = 32_768;
		await models.methods.refresh(undefined);
		await models.methods.refresh(undefined);
		expect(server.fetch).not.toHaveBeenCalled();
		expect(fake.calls.update).toHaveLength(1);
	});

	it("reserves an output for a detected context the server still runs with", async () => {
		const server = llamaServer(65_536);
		const fake = fakeWith(entry());
		const { storage } = await bootModels({ fake, fetch: server.fetch });
		await vi.waitFor(() => expect(savedLimit(fake)?.limit?.context).toBe(65_536));
		await vi.waitFor(() => expect(fake.calls.list).toBe(2));

		fake.config = { provider: { llama: entry({ context: 65_536, output: 0 }) } };
		await bootModels({ fake, fetch: server.fetch, storage });

		await vi.waitFor(() =>
			expect(savedLimit(fake)?.limit).toEqual({ context: 65_536, output: 13_107 }),
		);
	});

	it("remembers whose limits it saved even when Kilo can't reload afterwards", async () => {
		const { asShell, fake } = await bootModels({ fetch: llamaServer(null).fetch });
		const failReload = () =>
			vi
				.spyOn(fake.client, "disposeInstances")
				.mockRejectedValueOnce(new KernelError("UNAVAILABLE", "reload failed"));
		const shown = async () =>
			(await asShell.methods.customAiProvider({ aiProviderId: "llama" }))?.models[0];
		const detected = { contextWindow: 65_536, detectedContextWindow: 65_536 };
		await asShell.methods.saveCustomAiProvider(provider(detected));

		failReload();
		await expect(
			asShell.methods.saveCustomAiProvider(
				provider({ contextWindow: 65_536, maxOutputTokens: 13_107 }),
			),
		).rejects.toThrow("reload failed");
		expect(await shown()).toEqual({
			modelId: "qwen",
			name: "Qwen",
			contextWindow: 65_536,
			maxOutputTokens: 13_107,
		});

		await asShell.methods.saveCustomAiProvider(provider(detected));
		failReload();
		await expect(asShell.methods.disconnectAiProvider({ aiProviderId: "llama" })).rejects.toThrow(
			"reload failed",
		);
		fake.config = { provider: { llama: entry({ context: 65_536, output: 13_107 }) } };
		expect(await shown()).toMatchObject({ maxOutputTokens: 13_107 });
		expect(await shown()).not.toHaveProperty("detectedContextWindow");
	});

	it("recalculates a stale automatic output when a person changes the context", async () => {
		const server = llamaServer(null);
		const fake = fakeWith(entry({ context: 65_536, output: 0 }));
		const { models } = await bootModels({ fake, fetch: server.fetch });
		await vi.waitFor(() =>
			expect(savedLimit(fake)?.limit).toEqual({ context: 65_536, output: 13_107 }),
		);

		// A manual edit of Kilo's config leaves the old reserved output behind.
		fake.config = {
			provider: {
				llama: {
					...entry({ context: 16_384, output: 13_107 }),
				},
			},
		};
		await models.methods.refresh(undefined);

		await vi.waitFor(() =>
			expect(savedLimit(fake)?.limit).toEqual({ context: 16_384, output: 3_276 }),
		);
		expect(server.fetch).not.toHaveBeenCalled();
	});

	it("holds a save for the sync's write of the limit, so neither overwrites the other", async () => {
		const server = llamaServer(65_536);
		const fake = fakeWith(entry());
		let release!: () => void;
		const gate = new Promise<void>((resolve) => (release = resolve));
		let entered!: () => void;
		const started = new Promise<void>((resolve) => (entered = resolve));
		const update = fake.client.updateGlobalConfig;
		let first = true;
		fake.client.updateGlobalConfig = async (change) => {
			if (first) {
				first = false;
				entered();
				await gate;
			}
			await update(change);
		};
		const { asShell } = await bootModels({ fake, fetch: server.fetch });
		await started;

		const saving = asShell.methods.saveCustomAiProvider(provider({ contextWindow: 10_000 }));
		await new Promise((resolve) => setImmediate(resolve));
		expect(fake.calls.update).toHaveLength(0);

		release();
		await saving;
		expect(fake.calls.update).toHaveLength(2);
		expect(savedLimit(fake)?.limit?.context).toBe(10_000);
	});

	it("keeps detected limits and hidden reserved outputs when opened during a sync write", async () => {
		const server = llamaServer(65_536);
		const fake = fakeWith(entry());
		const { asShell, models, readsSettled } = await bootModels({ fake, fetch: server.fetch });
		await vi.waitFor(() => expect(savedLimit(fake)?.limit?.context).toBe(65_536));
		await readsSettled(2);

		let release!: () => void;
		const gate = new Promise<void>((resolve) => (release = resolve));
		let entered!: () => void;
		const started = new Promise<void>((resolve) => (entered = resolve));
		const list = fake.client.listAiProviders;
		let holdNext = true;
		fake.client.listAiProviders = async () => {
			if (holdNext) {
				holdNext = false;
				entered();
				await gate;
			}
			return list();
		};

		const editing = asShell.methods.customAiProvider({ aiProviderId: "llama" });
		await started;

		server.context = 32_768;
		await models.methods.refresh(undefined);
		await vi.waitFor(() => expect(server.fetch).toHaveBeenCalledTimes(2));
		await new Promise((resolve) => setImmediate(resolve));

		release();
		const shown = await editing;
		expect(shown?.models[0]).toMatchObject({
			contextWindow: 65_536,
			detectedContextWindow: 65_536,
		});
		expect(shown?.models[0]).not.toHaveProperty("maxOutputTokens");

		await vi.waitFor(() =>
			expect(savedLimit(fake)?.limit).toEqual({ context: 32_768, output: 6_553 }),
		);
	});

	it("treats the config write as the reload and doesn't reload again when a chat starts mid-write", async () => {
		const server = llamaServer(65_536);
		const fake = fakeWith(entry());
		let release!: () => void;
		const gate = new Promise<void>((resolve) => (release = resolve));
		let entered!: () => void;
		const started = new Promise<void>((resolve) => (entered = resolve));
		const update = fake.client.updateGlobalConfig;
		fake.client.updateGlobalConfig = async (change) => {
			entered();
			await gate;
			await update(change);
		};
		const { setChats } = await bootModels({
			fake,
			fetch: server.fetch,
			chats: chatsState("idle"),
		});
		await started;

		setChats(chatsState("busy"));
		release();
		await vi.waitFor(() => expect(fake.calls.list).toBe(2));
		expect(fake.calls.update).toHaveLength(1);
		expect(fake.calls.dispose).toBe(1);

		setChats(chatsState("idle"));
		await new Promise((resolve) => setImmediate(resolve));
		expect(fake.calls.dispose).toBe(1);
	});

	it("recomputes a change a busy run deferred once chats go idle", async () => {
		const server = llamaServer(65_536);
		const fake = fakeWith(entry());
		let release!: () => void;
		const gate = new Promise<void>((resolve) => (release = resolve));
		let entered!: () => void;
		const started = new Promise<void>((resolve) => (entered = resolve));
		const update = fake.client.updateGlobalConfig;
		let first = true;
		fake.client.updateGlobalConfig = async (change) => {
			if (first) {
				first = false;
				entered();
				await gate;
			}
			await update(change);
		};
		const { models, setChats } = await bootModels({
			fake,
			fetch: server.fetch,
			chats: chatsState("idle"),
		});
		await started;

		// A chat starts while the first write is in flight: the write itself disposes once and rereads.
		setChats(chatsState("busy"));
		release();
		await vi.waitFor(() => expect(fake.calls.list).toBe(2));
		expect(savedLimit(fake)?.limit?.context).toBe(65_536);
		expect(fake.calls.dispose).toBe(1);

		// The server restarts smaller; a run while still busy finds the change but can't write.
		server.context = 32_768;
		await models.methods.refresh(undefined);
		await vi.waitFor(() => expect(server.fetch).toHaveBeenCalledTimes(2));
		await new Promise((resolve) => setImmediate(resolve));
		expect(savedLimit(fake)?.limit?.context).toBe(65_536);
		expect(fake.calls.dispose).toBe(1);

		// Going idle recomputes and writes the deferred change.
		setChats(chatsState("idle"));
		await vi.waitFor(() => expect(savedLimit(fake)?.limit?.context).toBe(32_768));
		expect(fake.calls.dispose).toBe(2);
	});

	it("never changes a limit a person set", async () => {
		const server = llamaServer(32_768);
		const fake = fakeWith(entry({ context: 40_000, output: 0 }));
		const { models, asShell } = await bootModels({ fake, fetch: server.fetch });
		await models.methods.refresh(undefined);
		// Typing over a detected limit makes it theirs too.
		await asShell.methods.saveCustomAiProvider(
			provider({ contextWindow: 50_000, detectedContextWindow: 32_768 }),
		);
		await models.methods.refresh(undefined);

		expect(savedLimit(fake)?.limit?.context).toBe(50_000);
		expect(server.fetch).not.toHaveBeenCalled();
	});

	it("keeps an edit made while the server was being asked", async () => {
		const fake = fakeWith(entry());
		let answer!: (response: Response) => void;
		const fetch = vi.fn<typeof globalThis.fetch>(
			() => new Promise((resolve) => (answer = resolve)),
		);
		const { asShell } = await bootModels({ fake, fetch });
		await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());

		await asShell.methods.saveCustomAiProvider(provider({ contextWindow: 10_000 }));
		const reads = fake.calls.list;
		answer(Response.json({ default_generation_settings: { n_ctx: 65_536 } }));
		await asShell.methods.connectAiProvider({ aiProviderId: "openai", apiKey: "k" });
		await vi.waitFor(() => expect(fake.calls.list).toBeGreaterThan(reads));

		expect(savedLimit(fake)?.limit?.context).toBe(10_000);
	});

	it("drops an answer for a server whose saved routing changed during the request", async () => {
		const fake = fakeWith(entry());
		let answer!: (response: Response) => void;
		const fetch = vi.fn<typeof globalThis.fetch>(
			() => new Promise((resolve) => (answer = resolve)),
		);
		const { asShell } = await bootModels({ fake, fetch });
		await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
		fake.config = {
			provider: {
				llama: { ...entry(), options: { baseURL: LLAMA_URL, headers: { "X-Team": "new" } } },
			},
		};
		answer(Response.json({ default_generation_settings: { n_ctx: 65_536 } }));
		await asShell.methods.refresh(undefined);

		await new Promise((resolve) => setImmediate(resolve));
		expect(fake.calls.update).toEqual([]);
	});

	it.each([
		["running chats", chatsState("busy")],
		["the chats to be read", chatsState("idle", false)],
	])("waits for %s before changing Kilo's config", async (_, chats) => {
		const server = llamaServer(65_536);
		const fake = fakeWith(entry());
		const readConfig = vi.spyOn(fake.client, "readGlobalConfig");
		const { setChats } = await bootModels({ fake, fetch: server.fetch, chats });
		// The run reads the config again once the server answered, then checks the
		// chats without waiting for anything else: the next macrotask is after that.
		await vi.waitFor(() =>
			expect(readConfig.mock.invocationCallOrder.at(-1)).toBeGreaterThan(
				server.fetch.mock.invocationCallOrder[0] ?? Infinity,
			),
		);
		await new Promise((resolve) => setImmediate(resolve));
		expect(fake.calls.update).toEqual([]);
		expect(server.fetch).toHaveBeenCalledTimes(1);

		// With no run left, only the chats finishing can start another.
		setChats(chatsState("idle"));

		await vi.waitFor(() => expect(savedLimit(fake)?.limit?.context).toBe(65_536));
		expect(server.fetch).toHaveBeenCalledTimes(2);
		expect(fake.calls.update).toHaveLength(1);
	});

	it("leaves the limit alone when the server is down or its context can't fit the max output", async () => {
		const server = llamaServer(null);
		const fake = fakeWith({
			...entry(),
			models: { qwen: { name: "Qwen", limit: { context: 0, output: 8_192 } } },
		});
		const { models } = await bootModels({ fake, fetch: server.fetch });
		await vi.waitFor(() => expect(server.fetch).toHaveBeenCalledTimes(1));
		server.context = 4_096;
		await models.methods.refresh(undefined);
		await vi.waitFor(() => expect(server.fetch).toHaveBeenCalledTimes(2));
		server.context = 16_384;
		await models.methods.refresh(undefined);

		await vi.waitFor(() =>
			expect(savedLimit(fake)?.limit).toEqual({ context: 16_384, output: 8_192 }),
		);
		expect(fake.calls.update).toHaveLength(1);
	});

	it("writes once even when Kilo keeps showing the old limit, and survives a failed write", async () => {
		const server = llamaServer(65_536);
		const fake = fakeWith(entry());
		const update = vi
			.spyOn(fake.client, "updateGlobalConfig")
			.mockRejectedValueOnce(new Error("read-only"))
			.mockResolvedValue(undefined);
		const { models, readsSettled } = await bootModels({ fake, fetch: server.fetch });
		await vi.waitFor(() => expect(update).toHaveBeenCalledTimes(1));

		await models.methods.refresh(undefined);
		await vi.waitFor(() => expect(update).toHaveBeenCalledTimes(2));
		await readsSettled(3);
		expect(update).toHaveBeenCalledTimes(2);
	});

	it("skips a limit that another config file overrides, without recording it as derived, until a different limit is detected", async () => {
		const server = llamaServer(65_536);
		const fake = fakeWith(entry());
		let effective = structuredClone(fake.config);
		let overridden = true;
		fake.client.readGlobalConfig = async () => (overridden ? effective : fake.config);
		const { asShell, models, readsSettled } = await bootModels({ fake, fetch: server.fetch });

		await vi.waitFor(() => expect(fake.calls.update).toHaveLength(1));
		await readsSettled(2);
		expect(fake.calls.dispose).toBe(1);

		// A later checked read sees the same limit still overridden: no write, no reload.
		await models.methods.refresh(undefined);
		await vi.waitFor(() => expect(server.fetch).toHaveBeenCalledTimes(2));
		await new Promise((resolve) => setImmediate(resolve));
		expect(fake.calls.update).toHaveLength(1);
		expect(fake.calls.dispose).toBe(1);

		// The unapplied limit wasn't recorded in derived limits.
		effective = { provider: { llama: entry({ context: 65_536, output: 13_107 }) } };
		const shown = (await asShell.methods.customAiProvider({ aiProviderId: "llama" }))?.models[0];
		expect(shown).not.toHaveProperty("detectedContextWindow");
		expect(shown).toMatchObject({ contextWindow: 65_536, maxOutputTokens: 13_107 });
		effective = { provider: { llama: entry() } };

		// A different limit detected later may be tried again, and is skipped too if still overridden.
		server.context = 32_768;
		await models.methods.refresh(undefined);
		await vi.waitFor(() => expect(fake.calls.update).toHaveLength(2));
		await readsSettled(6);
		expect(fake.calls.dispose).toBe(2);

		await models.methods.refresh(undefined);
		await vi.waitFor(() => expect(server.fetch).toHaveBeenCalledTimes(4));
		await new Promise((resolve) => setImmediate(resolve));
		expect(fake.calls.update).toHaveLength(2);
		expect(fake.calls.dispose).toBe(2);

		// Once the override is gone and a new limit is detected, it applies and is recorded as derived.
		fake.config = { provider: { llama: entry() } };
		overridden = false;
		server.context = 16_384;
		await models.methods.refresh(undefined);
		await vi.waitFor(() => expect(fake.calls.update).toHaveLength(3));
		await vi.waitFor(async () => {
			const updated = (await asShell.methods.customAiProvider({ aiProviderId: "llama" }))
				?.models[0];
			expect(updated).toMatchObject({ contextWindow: 16_384, detectedContextWindow: 16_384 });
			expect(updated).not.toHaveProperty("maxOutputTokens");
		});
	});

	it("keeps following a model when the read after the write fails", async () => {
		const server = llamaServer(65_536);
		const fake = fakeWith(entry());
		const update = fake.client.updateGlobalConfig;
		const read = fake.client.readGlobalConfig;
		let failNextRead = false;
		let firstWrite = true;
		fake.client.updateGlobalConfig = async (change) => {
			await update(change);
			if (firstWrite) {
				firstWrite = false;
				failNextRead = true;
			}
		};
		fake.client.readGlobalConfig = async () => {
			if (failNextRead) {
				failNextRead = false;
				throw new Error("connection dropped");
			}
			return read();
		};

		const { asShell, models, readsSettled } = await bootModels({ fake, fetch: server.fetch });
		await vi.waitFor(() => expect(fake.calls.update).toHaveLength(1));
		await readsSettled(2);

		const shown = (await asShell.methods.customAiProvider({ aiProviderId: "llama" }))?.models[0];
		expect(shown).toMatchObject({ contextWindow: 65_536, detectedContextWindow: 65_536 });
		expect(shown).not.toHaveProperty("maxOutputTokens");

		server.context = 32_768;
		await models.methods.refresh(undefined);
		await vi.waitFor(() =>
			expect(savedLimit(fake)?.limit).toEqual({ context: 32_768, output: 6_553 }),
		);
		const updated = (await asShell.methods.customAiProvider({ aiProviderId: "llama" }))?.models[0];
		expect(updated).toMatchObject({ contextWindow: 32_768, detectedContextWindow: 32_768 });
		expect(updated).not.toHaveProperty("maxOutputTokens");
	});

	it("records a written limit as detected and doesn't skip it when the read after the write returns empty", async () => {
		const server = llamaServer(65_536);
		const fake = fakeWith(entry());
		const update = fake.client.updateGlobalConfig;
		const read = fake.client.readGlobalConfig;
		let emptyNextRead = false;
		let firstWrite = true;
		fake.client.updateGlobalConfig = async (change) => {
			await update(change);
			if (firstWrite) {
				firstWrite = false;
				emptyNextRead = true;
			}
		};
		fake.client.readGlobalConfig = async () => {
			if (emptyNextRead) {
				emptyNextRead = false;
				return {};
			}
			return read();
		};

		const { asShell, models, readsSettled } = await bootModels({ fake, fetch: server.fetch });
		await vi.waitFor(() => expect(fake.calls.update).toHaveLength(1));
		await readsSettled(2);

		const shown = (await asShell.methods.customAiProvider({ aiProviderId: "llama" }))?.models[0];
		expect(shown).toMatchObject({ contextWindow: 65_536, detectedContextWindow: 65_536 });
		expect(shown).not.toHaveProperty("maxOutputTokens");

		// Not added to skipped: if the saved limit is missing again, the same 65_536 can still be written.
		fake.config = { provider: { llama: entry() } };
		await models.methods.refresh(undefined);
		await vi.waitFor(() => expect(fake.calls.update).toHaveLength(2));
	});

	it("records whichever limit field took effect when another config file overrides only one half", async () => {
		const server = llamaServer(65_536);
		const fake = fakeWith(entry());
		// Simulate an opencode.json overriding only `limit.output` to 0 while `limit.context` takes effect.
		const read = fake.client.readGlobalConfig;
		fake.client.readGlobalConfig = async () => {
			const current = await read();
			const context = (
				current.provider?.llama as
					| { models?: { qwen?: { limit?: { context?: number } } } }
					| undefined
			)?.models?.qwen?.limit?.context;
			if (context === undefined) return current;
			return {
				...current,
				provider: {
					...current.provider,
					llama: entry({ context, output: 0 }),
				},
			};
		};

		const { asShell, models, readsSettled } = await bootModels({ fake, fetch: server.fetch });
		await vi.waitFor(() => expect(fake.calls.update).toHaveLength(1));
		await readsSettled(2);

		// Context took effect and was recorded as detected, so the editor shows it as detected.
		const shown = (await asShell.methods.customAiProvider({ aiProviderId: "llama" }))?.models[0];
		expect(shown).toMatchObject({ contextWindow: 65_536, detectedContextWindow: 65_536 });

		// Same limit on a later read is skipped (no extra write or reload).
		await models.methods.refresh(undefined);
		await vi.waitFor(() => expect(server.fetch).toHaveBeenCalledTimes(2));
		await new Promise((resolve) => setImmediate(resolve));
		expect(fake.calls.update).toHaveLength(1);

		// Because context was recorded as derived, a new server context is still followed.
		server.context = 32_768;
		await models.methods.refresh(undefined);
		await vi.waitFor(() => expect(fake.calls.update).toHaveLength(2));
		expect(savedLimit(fake)?.limit?.context).toBe(32_768);
	});

	it("asks nothing of AI providers a plugin manages", async () => {
		const server = llamaServer(65_536);
		const fake = createFakeKiloClient({
			list: { all: [kilo, local], connected: ["kilo", "local-server"] },
			config: { provider: { "local-server": entry() } },
		});
		const { models } = await bootModels({
			fake,
			fetch: server.fetch,
			localServer: true,
			serverStatus: "stopped",
		});
		await models.methods.refresh(undefined);
		expect(server.fetch).not.toHaveBeenCalled();
	});

	it("tells the form what the server runs with, and which saved limits came from it", async () => {
		const server = llamaServer(65_536);
		const { asShell, fake } = await bootModels({ fetch: server.fetch });

		await expect(
			asShell.methods.detectCustomModelContext({
				baseUrl: LLAMA_URL,
				apiKey: "sk-typed",
				modelIds: ["qwen"],
			}),
		).resolves.toEqual({ contextWindows: { qwen: 65_536 } });
		await asShell.methods.saveCustomAiProvider(
			provider({ contextWindow: 65_536, detectedContextWindow: 65_536 }),
		);

		expect(savedLimit(fake)).toEqual({ name: "Qwen", limit: { context: 65_536, output: 13_107 } });
		const saved = await asShell.methods.customAiProvider({ aiProviderId: "llama" });
		expect(saved?.models[0]).toMatchObject({
			contextWindow: 65_536,
			detectedContextWindow: 65_536,
		});

		await asShell.methods.disconnectAiProvider({ aiProviderId: "llama" });
		await asShell.methods.saveCustomAiProvider(provider({ contextWindow: 65_536 }));
		const readded = await asShell.methods.customAiProvider({ aiProviderId: "llama" });
		expect(readded?.models[0]).not.toHaveProperty("detectedContextWindow");
	});

	it("lists the models a saved provider's server offers, with its stored key", async () => {
		const fetch = vi.fn<typeof globalThis.fetch>(async () =>
			Response.json({ data: [{ id: "qwen" }, { id: "gemma" }] }),
		);
		const { asShell } = await bootModels({
			fake: fakeWith(entry({ context: 1_000, output: 0 })),
			fetch,
		});

		await expect(
			asShell.methods.listCustomModels({ aiProviderId: "llama", baseUrl: LLAMA_URL }),
		).resolves.toEqual({ modelIds: ["qwen", "gemma"] });
		expect(authorizations(fetch)).toEqual(["Bearer sk-stored"]);
	});

	it("uses an explicit key or an empty one without starting the Kilo server when there are no headers", async () => {
		const fetch = vi.fn<typeof globalThis.fetch>(async () =>
			Response.json({ data: [{ id: "qwen" }] }),
		);
		const { asShell } = await bootModels({ withoutServer: true, fetch });
		const request = {
			aiProviderId: "llama",
			baseUrl: "http://127.0.0.1:8080/v1",
		};

		await expect(
			asShell.methods.listCustomModels({ ...request, apiKey: "sk-typed" }),
		).resolves.toEqual({ modelIds: ["qwen"] });
		await expect(asShell.methods.listCustomModels({ ...request, apiKey: "" })).resolves.toEqual({
			modelIds: ["qwen"],
		});
		expect(
			fetch.mock.calls.map(([, init]) => new Headers(init?.headers).get("authorization")),
		).toEqual(["Bearer sk-typed", null]);
	});

	it("tells the form why a server's models can't be listed", async () => {
		const { asShell } = await bootModels({ fetch: llamaServer(null).fetch });
		await expect(
			asShell.methods.listCustomModels({ baseUrl: "http://127.0.0.1/8080/v1" }),
		).rejects.toThrow(/Can't reach http:\/\/127\.0\.0\.1\/8080\/v1/);
	});

	it("sends a stored key only to the server it was saved for", async () => {
		const server = llamaServer(65_536);
		const { asShell } = await bootModels({
			fake: fakeWith(entry({ context: 1_000, output: 0 })),
			fetch: server.fetch,
		});
		const detect = (baseUrl: string, apiKey?: string) =>
			asShell.methods.detectCustomModelContext({
				aiProviderId: "llama",
				baseUrl,
				modelIds: ["qwen"],
				...(apiKey === undefined ? {} : { apiKey }),
			});

		await detect(LLAMA_URL);
		await detect(LLAMA_URL, "********");
		await detect("http://elsewhere.example/v1");
		await detect(LLAMA_URL, "");

		expect(authorizations(server.fetch)).toEqual([
			"Bearer sk-stored",
			"Bearer sk-stored",
			null,
			null,
		]);
	});

	it("sends saved headers only to the server they were saved for", async () => {
		const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json({ data: [] }));
		const headers = { "X-Token": "literal-secret", "X-Env": "{env:LLAMA_TOKEN}" };
		const saved = entry({ context: 1_000, output: 0 });
		const { asShell } = await bootModels({
			fake: fakeWith({ ...saved, options: Object.assign(saved.options, { headers }) }),
			fetch,
			env: { LLAMA_TOKEN: "expanded-secret" },
		});
		const sent = async (
			baseUrl: string,
			input: { headers: Record<string, string>; apiKey?: string },
		) => {
			fetch.mockClear();
			const request = { aiProviderId: "llama", baseUrl, ...input };
			await asShell.methods.listCustomModels(request);
			await asShell.methods.detectCustomModelContext({ ...request, modelIds: ["qwen"] });
			return fetch.mock.calls.map(([, init]) => {
				const {
					accept: _,
					authorization: __,
					...custom
				} = Object.fromEntries(new Headers(init?.headers));
				return custom;
			});
		};
		const elsewhere = "http://elsewhere.example/v1";

		for (const request of await sent(LLAMA_URL, { headers })) {
			expect(request).toEqual({ "x-token": "literal-secret", "x-env": "expanded-secret" });
		}
		// Typed headers go as they are, even on the server's own origin.
		const typed = { ...headers, "X-New": "{env:LLAMA_TOKEN}" };
		for (const request of await sent(LLAMA_URL, { headers: typed })) {
			expect(request).toEqual({
				"x-token": "literal-secret",
				"x-env": "expanded-secret",
				"x-new": "{env:LLAMA_TOKEN}",
			});
		}
		// Not when moved to another name, nor beside a key typed for the new server.
		const moved = { ...headers, "X-Renamed": " literal-secret ", "X-New": "typed" };
		for (const request of await sent(elsewhere, { headers: moved, apiKey: "sk-new" })) {
			expect(request).toEqual({ "x-new": "typed" });
		}
	});
});
