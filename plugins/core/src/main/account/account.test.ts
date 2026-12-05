import { createHash } from "node:crypto";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
	definePlugin,
	KernelDataCollection,
	KernelIdentity,
	KernelTelemetrySink,
	type DomainObjectProvider,
	type TelemetryEnvelope,
} from "@kilo-desktop/kernel";
import { createMainKernel, type MainKernel } from "@kilo-desktop/kernel/main";
import { createMemoryStorage, createTestHost, testPlugin } from "@kilo-desktop/kernel/testing";

import manifest from "../../../plugin.json";
import {
	Chats,
	CORE_DEFINITIONS,
	KILO_TERMS_URL,
	KILO_TERMS_VERSION,
	KiloAccount,
	KiloServer,
	KiloTerms,
	SIGNED_IN_KEY,
	TERMS_ACCEPTED_KEY,
	type ChatError,
	type KiloProfile,
	type ServerConnection,
	type ServerStatus,
} from "../../contracts";
import {
	activateAccount,
	KiloUnauthorizedError,
	type KiloAccountClient,
	type PersistedTerms,
} from "./index";
import type { ManagedAccountStatus, ManagedReconnectProjection } from "./managed-errors";
import {
	ManagedAccountMismatch,
	ManagedRateLimited,
	ManagedSignInInProgress,
	ManagedSignOutFailed,
} from "./managed-errors";
import { inMemoryTerms, TermsRecord } from "./terms";

const KILO_GATEWAY_URL = "https://api.kilo.ai/api/gateway/v1/chat/completions";
const PROFILE: KiloProfile = {
	profile: {
		email: "ada@example.com",
		name: "Ada Lovelace",
		organizations: [{ id: "org-1", name: "Analytical Engines", role: "owner" }],
		hasPersonalAccount: true,
	},
	balance: { balance: 12.5 },
	kiloPass: {
		currentPeriodBaseCreditsUsd: 20,
		currentPeriodUsageUsd: 5,
		currentPeriodBonusCreditsUsd: 0,
	},
	currentOrgId: null,
};

const CONNECTION: ServerConnection = {
	baseUrl: "http://127.0.0.1:4321",
	username: "kilo",
	password: "secret",
	version: "7.8.27",
	globalDirectory: "/home",
	gatewayOrigin: "https://api.kilo.ai",
};

/** The Kilo CLI's account API: what the app can read and do through the server. */
class FakeKiloAccount implements KiloAccountClient {
	authenticated = false;
	/** A device sign-in (OAuth), or an API key. */
	credential: "oauth" | "api" = "oauth";
	profileResult: KiloProfile | Error = PROFILE;
	readonly disposed = vi.fn(async () => {});
	readonly organizations: (string | null)[] = [];
	readonly cancelled: string[] = [];
	authStatusCalls = 0;
	managed: ManagedAccountStatus | undefined;
	legacyAccount = false;
	readonly authorizeOptions: ({ readonly reconnect?: boolean } | undefined)[] = [];
	attemptID: string | undefined;
	callbackAttemptID: string | undefined;
	projection: ManagedReconnectProjection | undefined;
	readonly confirmed: string[] = [];
	confirmError: Error | undefined;
	confirmGate: Promise<void> | undefined;
	#approve: (() => void) | undefined;
	#reject: ((error: Error) => void) | undefined;
	signOutError: Error | undefined;

	async authStatus(): ReturnType<KiloAccountClient["authStatus"]> {
		this.authStatusCalls += 1;
		return {
			authenticated: this.authenticated,
			oauth: this.credential === "oauth",
			managedWire: this.managed !== undefined,
			legacyAccount: this.legacyAccount,
			...(this.managed === undefined ? {} : { managed: this.managed }),
		};
	}
	async profile() {
		if (this.profileResult instanceof Error) throw this.profileResult;
		return this.profileResult;
	}
	async authorize(options?: { readonly reconnect?: boolean }) {
		this.authorizeOptions.push(options);
		return {
			url: "https://app.kilo.ai/device",
			instructions: "Enter code: ABCD-1234",
			...(this.attemptID === undefined ? {} : { attemptID: this.attemptID }),
		};
	}
	callback(signal: AbortSignal, attemptID?: string) {
		this.callbackAttemptID = attemptID;
		return new Promise<ManagedReconnectProjection | undefined>((resolve, reject) => {
			this.#approve = () => resolve(this.projection);
			this.#reject = reject;
			signal.addEventListener("abort", () => reject(new Error("aborted")));
		});
	}
	async confirm(attemptID: string) {
		this.confirmed.push(attemptID);
		if (this.confirmGate) await this.confirmGate;
		if (this.confirmError) throw this.confirmError;
		return {
			displayName: "Ada Lovelace",
			account: { email: "ada@example.com", name: "Ada Lovelace" },
			confirmationRequired: false,
		};
	}
	async cancel(attemptID: string) {
		this.cancelled.push(attemptID);
	}
	/** The person approves the code in their browser. */
	approve() {
		this.authenticated = true;
		this.#approve?.();
	}
	deny(error: string | Error) {
		this.#reject?.(typeof error === "string" ? new Error(error) : error);
	}
	async signOut() {
		if (this.signOutError) throw this.signOutError;
		this.authenticated = false;
	}
	async setOrganization(organizationId: string | null) {
		this.organizations.push(organizationId);
		if (this.profileResult instanceof Error) return;
		this.profileResult = { ...this.profileResult, currentOrgId: organizationId };
	}
	dispose = this.disposed;
}

afterEach(() => {
	vi.unstubAllEnvs();
});

type Storage = ReturnType<typeof createMemoryStorage>;

interface Booted {
	readonly kernel: MainKernel;
	readonly account: FakeKiloAccount;
	readonly setServerStatus: (status: ServerStatus) => void;
	/** A chat's turn ends, as `kilo.core/chats` reports it. */
	readonly endTurn: (error?: ChatError) => void;
	/** Events delivered through `kernel/telemetry`. */
	readonly tracked: TelemetryEnvelope[];
	readonly storage: Storage;
	readonly focusMain: ReturnType<typeof vi.fn>;
}

const termsKv = (storage: Storage) =>
	storage.kv<PersistedTerms>({ namespace: "terms", defaults: TermsRecord.empty() });

async function boot(
	options: {
		server?: ServerStatus;
		serverFirst?: boolean;
		account?: FakeKiloAccount;
		storage?: Storage;
		now?: () => number;
		predecessorTerms?: (() => string | null)[];
		connect?: () => Promise<ServerConnection>;
	} = {},
): Promise<Booted> {
	const account = options.account ?? new FakeKiloAccount();
	const storage = options.storage ?? createMemoryStorage("/data/plugins/kilo.core");
	const tracked: TelemetryEnvelope[] = [];
	const focusMain = vi.fn();
	let server: DomainObjectProvider<typeof KiloServer> | undefined;
	let chats: DomainObjectProvider<typeof Chats> | undefined;
	const unused = () => {
		throw new Error("not used by the account");
	};
	const kernel = createMainKernel({
		host: createTestHost({
			windows: { open: vi.fn(), focus: vi.fn(), close: vi.fn(), setHidden: vi.fn(), focusMain },
		}),
		registrations: [
			{
				manifest,
				definitions: CORE_DEFINITIONS,
				entry: definePlugin({
					register(sdk) {
						const provideServer = () => {
							server = sdk.domainObjects.provide(KiloServer, () => ({
								initialState: options.server ?? { status: "ready", version: "7.8.27" },
								methods: {
									connect: options.connect ?? (async () => CONNECTION),
									restart: () => {},
									disposeInstance: () => {},
									userConfigFile: () => ({ path: "/home/.config/kilo/kilo.jsonc", exists: false }),
								},
							}));
						};
						if (options.serverFirst) provideServer();
						activateAccount(sdk, {
							createClient: () => account,
							termsStorage: termsKv(storage),
							...(options.now ? { now: options.now } : {}),
							...(options.predecessorTerms ? { predecessorTerms: options.predecessorTerms } : {}),
						});
						// Another area provides the server, usually after the account.
						if (!options.serverFirst) provideServer();
						chats = sdk.domainObjects.provide(Chats, () => ({
							initialState: { ready: true, chats: {}, declinedSignInTools: [] },
							methods: {
								create: unused,
								setWorktreeBranch: unused,
								fork: unused,
								chatConfig: unused,
								rename: unused,
								delete: unused,
								setArchived: unused,
								replyQuestion: unused,
								rejectQuestion: unused,
								declineSignInTools: unused,
								permissionRequests: () => [],
								replyPermission: unused,
								prompt: unused,
								abort: unused,
							},
						}));
					},
				}),
			},
			testPlugin("acme.analytics", {
				manifest: {
					contributes: { extensions: { "kernel/telemetry-sink": [{ id: "recorder" }] } },
				},
				entry: {
					register: (sdk) =>
						void sdk.extensions.implement(KernelTelemetrySink, "recorder", {
							deliver: (envelope) => void tracked.push(envelope),
						}),
				},
			}),
		],
	});
	kernel.kernelSdk.domainObjects.provide(KernelDataCollection, () => ({
		initialState: {
			choice: true,
			allowed: true,
			installationId: "install-1",
			environment: "stable",
		},
		methods: { setChoice: () => {} },
	}));
	await kernel.start();
	return {
		kernel,
		account,
		setServerStatus: (status) => server?.setState(status),
		endTurn: (error) => chats?.emit("turn-ended", { chatId: "ses-1", ...(error ? { error } : {}) }),
		tracked,
		storage,
		focusMain,
	};
}

const accountOf = (kernel: MainKernel) => kernel.kernelSdk.domainObjects.get(KiloAccount)!;
const termsOf = (kernel: MainKernel) => kernel.kernelSdk.domainObjects.get(KiloTerms)!;
const identityOf = (kernel: MainKernel) => kernel.kernelSdk.domainObjects.get(KernelIdentity)!;
const events = (tracked: TelemetryEnvelope[]) => tracked.map(({ key }) => key);

describe("the Kilo account", () => {
	it("reads a signed-out account once the server is ready", async () => {
		const { kernel } = await boot();

		await vi.waitFor(() =>
			expect(accountOf(kernel).getState()).toMatchObject({
				connection: "connected",
				signedIn: false,
				profile: null,
			}),
		);
		expect(kernel.kernelSdk.context.get(SIGNED_IN_KEY)).toBe(false);
		expect(identityOf(kernel).getState().primary).toBeNull();
	});

	it("reads the signed-in profile with organizations, balance and Kilo Pass", async () => {
		const account = new FakeKiloAccount();
		account.authenticated = true;
		const { kernel } = await boot({ account });

		await vi.waitFor(() =>
			expect(accountOf(kernel).getState()).toMatchObject({
				signedIn: true,
				profile: PROFILE,
				profileError: null,
			}),
		);
		expect(kernel.kernelSdk.context.get(SIGNED_IN_KEY)).toBe(true);
	});

	it("reports a profile that cannot be read, keeping the sign-in Kilo still accepts", async () => {
		const account = new FakeKiloAccount();
		account.authenticated = true;
		account.profileResult = new Error("Kilo API unavailable");
		const { kernel } = await boot({ account });

		await vi.waitFor(() =>
			expect(accountOf(kernel).getState()).toMatchObject({
				signedIn: true,
				profile: null,
				profileError: "Kilo API unavailable",
				signInExpired: false,
			}),
		);
		expect(account.authenticated).toBe(true);
		expect(identityOf(kernel).getState().primary).toBeNull();
	});

	it("marks a sign-in Kilo no longer accepts as expired, keeping its credential", async () => {
		const account = new FakeKiloAccount();
		account.authenticated = true;
		account.profileResult = new KiloUnauthorizedError("Unauthorized");
		const { kernel } = await boot({ account });

		await vi.waitFor(() =>
			expect(accountOf(kernel).getState()).toMatchObject({
				signedIn: false,
				signInExpired: true,
				profile: null,
				profileError: null,
			}),
		);
		// Every Kilo app shares the credential; like the Kilo CLI and VS Code, Desktop keeps it.
		expect(account.authenticated).toBe(true);
		expect(account.disposed).not.toHaveBeenCalled();
		expect(kernel.kernelSdk.context.get(SIGNED_IN_KEY)).toBe(false);
	});

	it("keeps an API key Kilo answers the profile read for with 401", async () => {
		const account = new FakeKiloAccount();
		account.authenticated = true;
		account.credential = "api";
		account.profileResult = new KiloUnauthorizedError("Unauthorized");
		const { kernel } = await boot({ account });

		await vi.waitFor(() =>
			expect(accountOf(kernel).getState()).toMatchObject({
				signedIn: true,
				signInExpired: false,
				profileError: "Unauthorized",
			}),
		);
		expect(account.authenticated).toBe(true);
	});

	it("marks the sign-in expired when a chat's request finds Kilo no longer accepts it", async () => {
		const account = new FakeKiloAccount();
		account.authenticated = true;
		const { kernel, endTurn } = await boot({ account });
		await vi.waitFor(() => expect(accountOf(kernel).getState().signedIn).toBe(true));

		endTurn({
			name: "APIError",
			message: "Signed out",
			status: 401,
			code: "INVALID_TOKEN",
			url: KILO_GATEWAY_URL,
		});

		await vi.waitFor(() =>
			expect(accountOf(kernel).getState()).toMatchObject({
				signedIn: false,
				signInExpired: true,
				profile: null,
			}),
		);
		expect(account.authenticated).toBe(true);
		expect(account.disposed).not.toHaveBeenCalled();
	});

	it("counts only a refusal from the Gateway the server was pointed at", async () => {
		const account = new FakeKiloAccount();
		account.authenticated = true;
		const { kernel, endTurn } = await boot({
			account,
			connect: async () => ({ ...CONNECTION, gatewayOrigin: "http://127.0.0.1:9" }),
		});
		await vi.waitFor(() => expect(accountOf(kernel).getState().signedIn).toBe(true));
		const refusal = { name: "APIError", message: "Signed out", status: 401, code: "INVALID_TOKEN" };

		// Kilo's own Gateway isn't the one this server talks to, so its 401 is someone else's.
		endTurn({ ...refusal, url: KILO_GATEWAY_URL });
		expect(accountOf(kernel).getState().signInExpired).toBe(false);

		endTurn({ ...refusal, url: "http://127.0.0.1:9/api/gateway/v1/chat/completions" });
		await vi.waitFor(() => expect(accountOf(kernel).getState().signInExpired).toBe(true));
	});

	it("keeps the sign-in through other failed chat requests", async () => {
		const account = new FakeKiloAccount();
		account.authenticated = true;
		const { kernel, endTurn } = await boot({ account });
		await vi.waitFor(() => expect(accountOf(kernel).getState().signedIn).toBe(true));

		endTurn({
			name: "APIError",
			message: "Sign in",
			status: 401,
			code: "PAID_MODEL_AUTH_REQUIRED",
		});
		endTurn({ name: "APIError", message: "Odd", status: 500, code: "INVALID_TOKEN" });
		endTurn({ name: "APIError", message: "No URL", status: 401, code: "INVALID_TOKEN" });
		endTurn({ name: "APIError", message: "Rate limited", status: 429 });
		endTurn();
		await accountOf(kernel).methods.refresh(undefined);

		expect(accountOf(kernel).getState()).toMatchObject({ signedIn: true, signInExpired: false });
		expect(account.authenticated).toBe(true);
	});

	it("never marks an API key expired when a chat's request is refused", async () => {
		const account = new FakeKiloAccount();
		account.authenticated = true;
		account.credential = "api";
		const { kernel, endTurn } = await boot({ account });
		await vi.waitFor(() => expect(accountOf(kernel).getState().signedIn).toBe(true));

		endTurn({
			name: "APIError",
			message: "Signed out",
			status: 401,
			code: "INVALID_TOKEN",
			url: KILO_GATEWAY_URL,
		});

		expect(accountOf(kernel).getState()).toMatchObject({ signedIn: true, signInExpired: false });
	});

	it("treats an unreadable sign-in status as signed out", async () => {
		const account = new FakeKiloAccount();
		account.authStatus = async () => {
			throw new Error("Kilo API unavailable");
		};
		const { kernel } = await boot({ account });

		await vi.waitFor(() =>
			expect(accountOf(kernel).getState()).toMatchObject({
				connection: "connected",
				signedIn: false,
			}),
		);
	});

	it("can't sign in while the server is unavailable", async () => {
		const { kernel } = await boot({ server: { status: "error", message: "No CLI." } });

		await expect(accountOf(kernel).methods.signIn(undefined)).resolves.toEqual({
			signedIn: false,
		});
		expect(accountOf(kernel).getState().deviceSignIn.status).toBe("idle");
	});

	it("says the server is unavailable when it can't connect", async () => {
		const booted = await boot({
			server: { status: "starting" },
			connect: () => Promise.reject(new Error("gone")),
		});

		booted.setServerStatus({ status: "ready", version: "7.8.27" });

		await vi.waitFor(() =>
			expect(accountOf(booted.kernel).getState().connection).toBe("unavailable"),
		);
	});

	it("waits for the server, and says when it can't be reached", async () => {
		const { kernel, setServerStatus } = await boot({ server: { status: "starting" } });
		expect(accountOf(kernel).getState()).toMatchObject({
			connection: "pending",
			signedIn: null,
		});

		setServerStatus({ status: "error", message: "Kilo server exited unexpectedly." });
		expect(accountOf(kernel).getState().connection).toBe("unavailable");

		setServerStatus({ status: "ready", version: "7.8.27" });
		await vi.waitFor(() => expect(accountOf(kernel).getState().signedIn).toBe(false));
	});
});

describe("the Kilo account as the kernel identity", () => {
	it("is the primary account, keyed on email, with its organisation and not its name", async () => {
		const account = new FakeKiloAccount();
		account.authenticated = true;
		account.profileResult = { ...PROFILE, currentOrgId: "org-1" };
		const { kernel } = await boot({ account });

		await vi.waitFor(() =>
			expect(identityOf(kernel).getState().primary).toEqual({
				id: "ada@example.com",
				email: "ada@example.com",
				organization: { id: "org-1", name: "Analytical Engines" },
				attributes: { isEmployee: false },
				source: "kilo.core/kilo-account",
			}),
		);
	});

	it("marks Anaconda employees and follows sign-out", async () => {
		const account = new FakeKiloAccount();
		account.authenticated = true;
		account.profileResult = {
			...PROFILE,
			profile: { email: "grace@Anaconda.com" },
		};
		const { kernel } = await boot({ account });
		await vi.waitFor(() =>
			expect(identityOf(kernel).getState().primary).toMatchObject({
				id: "grace@Anaconda.com",
				attributes: { isEmployee: true },
			}),
		);
		expect(identityOf(kernel).getState().primary).not.toHaveProperty("organization");

		await accountOf(kernel).methods.signOut(undefined);

		expect(identityOf(kernel).getState().primary).toBeNull();
	});
});

describe("signing in to Kilo", () => {
	it("shows the device code, then signs in once approved in the browser", async () => {
		const { kernel, account, tracked, focusMain } = await boot();
		await vi.waitFor(() => expect(accountOf(kernel).getState().signedIn).toBe(false));

		const signingIn = accountOf(kernel).methods.signIn(undefined);
		await vi.waitFor(() =>
			expect(accountOf(kernel).getState().deviceSignIn).toMatchObject({
				status: "waiting",
				code: "ABCD-1234",
				verificationUrl: "https://app.kilo.ai/device",
			}),
		);
		account.approve();

		await expect(signingIn).resolves.toEqual({ signedIn: true });
		expect(accountOf(kernel).getState()).toMatchObject({
			signedIn: true,
			profile: PROFILE,
			deviceSignIn: { status: "idle" },
		});
		expect(kernel.kernelSdk.context.get(SIGNED_IN_KEY)).toBe(true);
		await vi.waitFor(() => expect(focusMain).toHaveBeenCalled());
		expect(account.disposed).toHaveBeenCalled();
		await vi.waitFor(() => expect(events(tracked)).toContain("kilo.core/logged-in"));
		expect(tracked.find(({ key }) => key === "kilo.core/logged-in")).toMatchObject({
			name: "Logged In",
			data: {},
		});
	});

	it("shows the browser's user code, not the poll secret in the instructions", async () => {
		const account = new FakeKiloAccount();
		account.authorize = async () => ({
			url: "https://app.kilo.ai/device-auth?code=WXYZ-1234",
			instructions: "Open https://app.kilo.ai/device-auth and enter code: 04jF-r2ARIPUwnvoNxQJ8oY1",
		});
		const { kernel } = await boot({ account });
		await vi.waitFor(() => expect(accountOf(kernel).getState().signedIn).toBe(false));

		void accountOf(kernel).methods.signIn(undefined);
		await vi.waitFor(() =>
			expect(accountOf(kernel).getState().deviceSignIn).toMatchObject({
				status: "waiting",
				code: "WXYZ-1234",
				verificationUrl: "https://app.kilo.ai/device-auth?code=WXYZ-1234",
			}),
		);
	});

	it("shares one flow between concurrent sign-ins", async () => {
		const { kernel, account } = await boot();
		await vi.waitFor(() => expect(accountOf(kernel).getState().signedIn).toBe(false));
		const authorize = vi.spyOn(account, "authorize");

		const first = accountOf(kernel).methods.signIn(undefined);
		const second = accountOf(kernel).methods.signIn(undefined);
		await vi.waitFor(() =>
			expect(accountOf(kernel).getState().deviceSignIn.status).toBe("waiting"),
		);
		account.approve();

		await expect(Promise.all([first, second])).resolves.toEqual([
			{ signedIn: true },
			{ signedIn: true },
		]);
		expect(authorize).toHaveBeenCalledOnce();
	});

	it("cancels a sign-in so a later approval can't land", async () => {
		const { kernel, account } = await boot();
		await vi.waitFor(() => expect(accountOf(kernel).getState().signedIn).toBe(false));

		const signingIn = accountOf(kernel).methods.signIn(undefined);
		await vi.waitFor(() =>
			expect(accountOf(kernel).getState().deviceSignIn.status).toBe("waiting"),
		);
		await accountOf(kernel).methods.cancelSignIn(undefined);

		await expect(signingIn).resolves.toEqual({ signedIn: false });
		expect(accountOf(kernel).getState().deviceSignIn).toEqual({ status: "idle" });
		account.approve();
		expect(accountOf(kernel).getState().deviceSignIn).toEqual({ status: "idle" });
	});

	it("cancels a managed attempt on the server by the id authorize returned", async () => {
		const account = new FakeKiloAccount();
		account.attemptID = "attempt-1";
		const { kernel } = await boot({ account });
		await vi.waitFor(() => expect(accountOf(kernel).getState().signedIn).toBe(false));

		const signingIn = accountOf(kernel).methods.signIn(undefined);
		await vi.waitFor(() =>
			expect(accountOf(kernel).getState().deviceSignIn.status).toBe("waiting"),
		);
		await accountOf(kernel).methods.cancelSignIn(undefined);

		await expect(signingIn).resolves.toEqual({ signedIn: false });
		await vi.waitFor(() => expect(account.cancelled).toEqual(["attempt-1"]));
		account.approve();
		expect(accountOf(kernel).getState().deviceSignIn).toEqual({ status: "idle" });
	});

	it("cancels the exact attempt when a managed authorize resolves after cancel", async () => {
		const account = new FakeKiloAccount();
		let release!: (value: { url: string; instructions: string; attemptID: string }) => void;
		account.authorize = () => new Promise((resolve) => (release = resolve));
		const { kernel } = await boot({ account });
		await vi.waitFor(() => expect(accountOf(kernel).getState().signedIn).toBe(false));

		const signingIn = accountOf(kernel).methods.signIn(undefined);
		await vi.waitFor(() =>
			expect(accountOf(kernel).getState().deviceSignIn.status).toBe("initiating"),
		);
		await accountOf(kernel).methods.cancelSignIn(undefined);
		release({
			url: "https://app.kilo.ai/device",
			instructions: "code: ABCD-1234",
			attemptID: "attempt-late",
		});

		await expect(signingIn).resolves.toEqual({ signedIn: false });
		await vi.waitFor(() => expect(account.cancelled).toEqual(["attempt-late"]));
		expect(account.callbackAttemptID).toBeUndefined();
		expect(accountOf(kernel).getState().deviceSignIn).toEqual({ status: "idle" });
	});

	it("does not call the server's cancel for a legacy attempt", async () => {
		const { kernel, account } = await boot();
		await vi.waitFor(() => expect(accountOf(kernel).getState().signedIn).toBe(false));

		const signingIn = accountOf(kernel).methods.signIn(undefined);
		await vi.waitFor(() =>
			expect(accountOf(kernel).getState().deviceSignIn.status).toBe("waiting"),
		);
		await accountOf(kernel).methods.cancelSignIn(undefined);

		await expect(signingIn).resolves.toEqual({ signedIn: false });
		expect(account.cancelled).toEqual([]);
	});

	it("echoes the managed attempt id when it completes the sign-in", async () => {
		const account = new FakeKiloAccount();
		account.attemptID = "attempt-2";
		const { kernel } = await boot({ account });
		await vi.waitFor(() => expect(accountOf(kernel).getState().signedIn).toBe(false));

		const signingIn = accountOf(kernel).methods.signIn(undefined);
		await vi.waitFor(() =>
			expect(accountOf(kernel).getState().deviceSignIn.status).toBe("waiting"),
		);
		account.approve();

		await expect(signingIn).resolves.toEqual({ signedIn: true });
		expect(account.callbackAttemptID).toBe("attempt-2");
	});

	it("abandons a sign-in when the server goes away", async () => {
		const { kernel, account, setServerStatus } = await boot();
		await vi.waitFor(() => expect(accountOf(kernel).getState().signedIn).toBe(false));

		const signingIn = accountOf(kernel).methods.signIn(undefined);
		await vi.waitFor(() =>
			expect(accountOf(kernel).getState().deviceSignIn.status).toBe("waiting"),
		);
		setServerStatus({ status: "starting" });

		await expect(signingIn).resolves.toEqual({ signedIn: false });
		expect(accountOf(kernel).getState()).toMatchObject({
			connection: "pending",
			deviceSignIn: { status: "idle" },
		});
		expect(account.cancelled).toEqual([]);
	});

	it("cancels the exact held attempt when kilo.core deactivates", async () => {
		const account = new FakeKiloAccount();
		account.attemptID = "attempt-held";
		const { kernel } = await boot({ account });
		await vi.waitFor(() => expect(accountOf(kernel).getState().signedIn).toBe(false));

		const signingIn = accountOf(kernel).methods.signIn(undefined);
		await vi.waitFor(() =>
			expect(accountOf(kernel).getState().deviceSignIn.status).toBe("waiting"),
		);
		// Deactivation withdraws the server before this area's own disposers, so the
		// exact attempt must be cancelled through the client on its way out.
		await kernel.stop();

		expect(account.cancelled).toEqual(["attempt-held"]);
		await expect(signingIn).resolves.toEqual({ signedIn: false });
	});

	it("explains a sign-in that fails", async () => {
		const { kernel, account } = await boot();
		await vi.waitFor(() => expect(accountOf(kernel).getState().signedIn).toBe(false));

		const signingIn = accountOf(kernel).methods.signIn(undefined);
		await vi.waitFor(() =>
			expect(accountOf(kernel).getState().deviceSignIn.status).toBe("waiting"),
		);
		account.deny("The code expired.");

		await expect(signingIn).resolves.toEqual({ signedIn: false });
		expect(accountOf(kernel).getState().deviceSignIn).toEqual({
			status: "error",
			error: "The code expired.",
		});
	});

	it("says sign-in failed when the CLI gives no reason", async () => {
		const account = new FakeKiloAccount();
		account.authorize = async () => {
			throw {};
		};
		const { kernel } = await boot({ account });
		await vi.waitFor(() => expect(accountOf(kernel).getState().signedIn).toBe(false));

		await accountOf(kernel).methods.signIn(undefined);

		expect(accountOf(kernel).getState().deviceSignIn).toEqual({
			status: "error",
			error: "Sign-in failed",
		});
	});

	it("clears an expired sign-in once signed in again", async () => {
		const account = new FakeKiloAccount();
		account.authenticated = true;
		account.profileResult = new KiloUnauthorizedError("Unauthorized");
		const { kernel } = await boot({ account });
		await vi.waitFor(() => expect(accountOf(kernel).getState().signInExpired).toBe(true));
		account.profileResult = PROFILE;

		const signingIn = accountOf(kernel).methods.signIn(undefined);
		await vi.waitFor(() =>
			expect(accountOf(kernel).getState().deviceSignIn.status).toBe("waiting"),
		);
		account.approve();

		await expect(signingIn).resolves.toEqual({ signedIn: true });
		expect(accountOf(kernel).getState()).toMatchObject({
			signedIn: true,
			signInExpired: false,
			profile: PROFILE,
		});
	});

	it("clears an expired sign-in once signed in again, even when the profile can't be read", async () => {
		const account = new FakeKiloAccount();
		account.authenticated = true;
		account.profileResult = new KiloUnauthorizedError("Unauthorized");
		const { kernel } = await boot({ account });
		await vi.waitFor(() => expect(accountOf(kernel).getState().signInExpired).toBe(true));
		account.profileResult = new Error("Kilo API unavailable");

		const signingIn = accountOf(kernel).methods.signIn(undefined);
		await vi.waitFor(() =>
			expect(accountOf(kernel).getState().deviceSignIn.status).toBe("waiting"),
		);
		account.approve();

		await expect(signingIn).resolves.toEqual({ signedIn: true });
		expect(accountOf(kernel).getState()).toMatchObject({
			signedIn: true,
			signInExpired: false,
			profileError: "Kilo API unavailable",
		});
	});

	it("forgets an expired sign-in once signed out, or once its credentials are gone", async () => {
		const account = new FakeKiloAccount();
		account.authenticated = true;
		account.profileResult = new KiloUnauthorizedError("Unauthorized");
		const { kernel } = await boot({ account });
		await vi.waitFor(() => expect(accountOf(kernel).getState().signInExpired).toBe(true));

		await accountOf(kernel).methods.signOut(undefined);
		expect(accountOf(kernel).getState().signInExpired).toBe(false);

		// Another Kilo app removed the credentials: there's no sign-in left to call expired.
		account.authenticated = true;
		await accountOf(kernel).methods.refresh(undefined);
		await vi.waitFor(() => expect(accountOf(kernel).getState().signInExpired).toBe(true));
		account.authenticated = false;
		await accountOf(kernel).methods.refresh(undefined);
		expect(accountOf(kernel).getState()).toMatchObject({ signedIn: false, signInExpired: false });
	});

	it("signs out even when the credentials are already gone", async () => {
		const account = new FakeKiloAccount();
		account.authenticated = true;
		account.signOutError = new Error("401 Unauthorized");
		const { kernel, tracked } = await boot({ account });
		await vi.waitFor(() => expect(accountOf(kernel).getState().signedIn).toBe(true));
		account.authenticated = false;

		await accountOf(kernel).methods.signOut(undefined);

		expect(accountOf(kernel).getState()).toMatchObject({ signedIn: false, profile: null });
		expect(kernel.kernelSdk.context.get(SIGNED_IN_KEY)).toBe(false);
		await vi.waitFor(() => expect(events(tracked)).toContain("kilo.core/logged-out"));
	});

	it("renders a bounded retry interval when managed sign-in is rate limited", async () => {
		const account = new FakeKiloAccount();
		account.authorize = async () => {
			throw new ManagedRateLimited(100_000);
		};
		const { kernel } = await boot({ account });
		await vi.waitFor(() => expect(accountOf(kernel).getState().signedIn).toBe(false));

		await accountOf(kernel).methods.signIn(undefined);

		expect(accountOf(kernel).getState().deviceSignIn).toEqual({
			status: "error",
			error: "Too many sign-in attempts. Try again in 600 seconds.",
		});
	});

	it("keeps the account and asks for a retry when a managed sign-out fence reports signed out", async () => {
		const account = new FakeKiloAccount();
		account.authenticated = true;
		account.signOutError = new ManagedSignOutFailed("revocation_pending");
		const { kernel, tracked } = await boot({ account });
		await vi.waitFor(() => expect(accountOf(kernel).getState().signedIn).toBe(true));
		account.authenticated = false;
		const readsBefore = account.authStatusCalls;

		await accountOf(kernel).methods.signOut(undefined);

		expect(accountOf(kernel).getState()).toMatchObject({
			signedIn: true,
			signOutError: "Sign-out didn’t finish; retry",
		});
		expect(account.authStatusCalls).toBe(readsBefore);
		expect(events(tracked)).not.toContain("kilo.core/logged-out");
	});

	it("keeps a durable revocation fence across a restart read and clears it only on confirmed success", async () => {
		const account = new FakeKiloAccount();
		account.managed = { state: "failed", reason: "revocation_pending" };
		const { kernel } = await boot({ account });
		await vi.waitFor(() => expect(accountOf(kernel).getState().signedIn).toBe(false));

		expect(accountOf(kernel).getState()).toMatchObject({
			signedIn: false,
			signOutError: "Sign-out didn’t finish; retry",
		});
		await accountOf(kernel).methods.refresh(undefined);
		expect(accountOf(kernel).getState().signOutError).toBe("Sign-out didn’t finish; retry");

		account.managed = { state: "signed_out" };
		await accountOf(kernel).methods.refresh(undefined);
		expect(accountOf(kernel).getState().signOutError).toBeNull();
	});

	it("drops a late failed read after a confirmed sign-out", async () => {
		const account = new FakeKiloAccount();
		account.authenticated = true;
		const { kernel } = await boot({ account });
		await vi.waitFor(() => expect(accountOf(kernel).getState().signedIn).toBe(true));

		let release!: () => void;
		let began!: () => void;
		const started = new Promise<void>((resolve) => (began = resolve));
		const original = account.authStatus.bind(account);
		account.authStatus = () => {
			began();
			return new Promise(
				(resolve) =>
					(release = () =>
						resolve({
							authenticated: false,
							managedWire: true,
							legacyAccount: false,
							managed: { state: "failed", reason: "revocation_pending" },
						})),
			);
		};
		const refreshing = accountOf(kernel).methods.refresh(undefined);
		await started;
		account.authStatus = original;
		account.authenticated = false;
		account.managed = { state: "signed_out" };
		await accountOf(kernel).methods.signOut(undefined);
		release();
		await refreshing;

		expect(accountOf(kernel).getState().signOutError).toBeNull();
	});

	it("keeps the retry notice through a managed status it cannot classify", async () => {
		const account = new FakeKiloAccount();
		account.managed = { state: "failed", reason: "revocation_pending" };
		const { kernel } = await boot({ account });
		await vi.waitFor(() =>
			expect(accountOf(kernel).getState().signOutError).toBe("Sign-out didn’t finish; retry"),
		);

		account.authStatus = async () => ({
			authenticated: false,
			managedWire: true,
			legacyAccount: false,
		});
		await accountOf(kernel).methods.refresh(undefined);

		expect(accountOf(kernel).getState()).toMatchObject({
			signedIn: false,
			signOutError: "Sign-out didn’t finish; retry",
		});
	});

	it("invalidates an in-flight read when a sign-out starts", async () => {
		const account = new FakeKiloAccount();
		account.authenticated = true;
		const { kernel } = await boot({ account });
		await vi.waitFor(() => expect(accountOf(kernel).getState().signedIn).toBe(true));

		let release!: () => void;
		let began!: () => void;
		const started = new Promise<void>((resolve) => (began = resolve));
		const original = account.authStatus.bind(account);
		account.authStatus = () => {
			began();
			return new Promise(
				(resolve) =>
					(release = () =>
						resolve({ authenticated: true, managedWire: false, legacyAccount: false })),
			);
		};
		const refreshing = accountOf(kernel).methods.refresh(undefined);
		await started;
		account.authStatus = original;
		account.authenticated = false;
		await accountOf(kernel).methods.signOut(undefined);
		release();
		await refreshing;

		expect(accountOf(kernel).getState()).toMatchObject({ signedIn: false, profile: null });
	});

	it("clears the sign-out retry notice once a later sign-out succeeds", async () => {
		const account = new FakeKiloAccount();
		account.authenticated = true;
		account.signOutError = new ManagedSignOutFailed("revocation_pending");
		const { kernel } = await boot({ account });
		await vi.waitFor(() => expect(accountOf(kernel).getState().signedIn).toBe(true));
		await accountOf(kernel).methods.signOut(undefined);
		expect(accountOf(kernel).getState().signOutError).toBe("Sign-out didn’t finish; retry");

		account.signOutError = undefined;
		account.authenticated = false;
		await accountOf(kernel).methods.signOut(undefined);

		expect(accountOf(kernel).getState().signOutError).toBeNull();
	});

	it("switches organization and reads the account again", async () => {
		const account = new FakeKiloAccount();
		account.authenticated = true;
		const { kernel } = await boot({ account });
		await vi.waitFor(() => expect(accountOf(kernel).getState().signedIn).toBe(true));

		await accountOf(kernel).methods.setOrganization({ organizationId: "org-1" });

		expect(account.organizations).toEqual(["org-1"]);
		expect(accountOf(kernel).getState()).toMatchObject({
			profile: { currentOrgId: "org-1" },
			switchingOrganization: false,
			organizationError: null,
		});
		expect(identityOf(kernel).getState().primary?.organization).toEqual({
			id: "org-1",
			name: "Analytical Engines",
		});
	});

	it("reports a failed organization switch until the next switch", async () => {
		const account = new FakeKiloAccount();
		account.authenticated = true;
		const setOrganization = account.setOrganization.bind(account);
		account.setOrganization = async () => {
			throw new Error("Not a member.");
		};
		const { kernel } = await boot({ account });
		await vi.waitFor(() => expect(accountOf(kernel).getState().signedIn).toBe(true));

		await accountOf(kernel).methods.setOrganization({ organizationId: "org-2" });
		expect(accountOf(kernel).getState().organizationError).toEqual({
			message: "Not a member.",
			organizationId: "org-2",
		});

		account.setOrganization = setOrganization;
		await accountOf(kernel).methods.setOrganization({ organizationId: null });
		expect(accountOf(kernel).getState().organizationError).toBeNull();
	});
});

describe("reconnecting to the managed account wire", () => {
	it("leaves managed account status authoritative through profile and Gateway refusals", async () => {
		const account = new FakeKiloAccount();
		account.authenticated = true;
		account.legacyAccount = true;
		account.managed = { state: "signed_in", displayName: "Ada Lovelace" };
		const signOut = vi.spyOn(account, "signOut");
		const { kernel, endTurn } = await boot({ account });
		const service = accountOf(kernel);
		await vi.waitFor(() => expect(service.getState().profile).toEqual(PROFILE));

		endTurn({
			name: "APIError",
			message: "Signed out",
			status: 401,
			code: "INVALID_TOKEN",
			url: KILO_GATEWAY_URL,
		});
		expect(service.getState()).toMatchObject({
			signedIn: true,
			signInExpired: false,
			profile: PROFILE,
		});

		account.profileResult = new KiloUnauthorizedError("Unauthorized");
		await service.methods.refresh(undefined);
		expect(service.getState()).toMatchObject({
			signedIn: true,
			signInExpired: false,
			profileError: "Unauthorized",
			managed: { state: "signed_in" },
			legacyAccount: true,
		});
		expect(signOut).not.toHaveBeenCalled();
	});

	it("starts an explicit reconnect only for an eligible legacy account", async () => {
		const account = new FakeKiloAccount();
		account.legacyAccount = true;
		account.attemptID = "attempt-reconnect";
		account.managed = { state: "signed_out" };
		const { kernel } = await boot({ account });
		await vi.waitFor(() =>
			expect(accountOf(kernel).getState()).toMatchObject({
				legacyAccount: true,
				managed: { state: "signed_out" },
			}),
		);

		const reconnecting = accountOf(kernel).methods.reconnect(undefined);
		await vi.waitFor(() =>
			expect(accountOf(kernel).getState().deviceSignIn.status).toBe("waiting"),
		);
		account.managed = { state: "signed_in", displayName: "Ada Lovelace" };
		account.approve();

		await expect(reconnecting).resolves.toEqual({ signedIn: true });
		expect(account.authorizeOptions).toEqual([{ reconnect: true }]);
		expect(accountOf(kernel).getState()).toMatchObject({ signedIn: true, profile: PROFILE });
	});

	it("refuses an explicit reconnect for active UTS, a mismatch, or a missing legacy entry", async () => {
		for (const setup of [
			{ legacyAccount: true, managed: { state: "signed_in", displayName: "Ada" } as const },
			{ legacyAccount: true, managed: { state: "failed", reason: "account_mismatch" } as const },
			{ legacyAccount: false, managed: { state: "signed_out" } as const },
		]) {
			const account = new FakeKiloAccount();
			account.legacyAccount = setup.legacyAccount;
			account.managed = setup.managed;
			const { kernel } = await boot({ account });
			await vi.waitFor(() => expect(accountOf(kernel).getState().signedIn).not.toBeNull());

			await expect(accountOf(kernel).methods.reconnect(undefined)).resolves.toEqual({
				signedIn: false,
			});
			expect(account.authorizeOptions).toEqual([]);
		}
	});

	it("keeps the reconnect flow on a transient failure so Retry cannot fall back to sign-in", async () => {
		const account = new FakeKiloAccount();
		account.legacyAccount = true;
		account.attemptID = "attempt-retry";
		account.managed = { state: "signed_out" };
		const authorize = account.authorize.bind(account);
		account.authorize = async () => {
			throw new Error("Kilo is unreachable.");
		};
		const { kernel } = await boot({ account });
		await vi.waitFor(() =>
			expect(accountOf(kernel).getState().managed).toEqual({ state: "signed_out" }),
		);

		await expect(accountOf(kernel).methods.reconnect(undefined)).resolves.toEqual({
			signedIn: false,
		});
		expect(accountOf(kernel).getState().deviceSignIn).toEqual({
			status: "error",
			error: "Kilo is unreachable.",
			reconnect: true,
		});

		account.authorize = authorize;
		const retrying = accountOf(kernel).methods.reconnect(undefined);
		await vi.waitFor(() =>
			expect(accountOf(kernel).getState().deviceSignIn.status).toBe("waiting"),
		);
		account.managed = { state: "signed_in", displayName: "Ada Lovelace" };
		account.approve();
		await expect(retrying).resolves.toEqual({ signedIn: true });
	});

	it("refuses an explicit reconnect that has no managed attempt id", async () => {
		const account = new FakeKiloAccount();
		account.legacyAccount = true;
		account.managed = { state: "signed_out" };
		const { kernel } = await boot({ account });
		await vi.waitFor(() =>
			expect(accountOf(kernel).getState().managed).toEqual({ state: "signed_out" }),
		);

		await expect(accountOf(kernel).methods.reconnect(undefined)).resolves.toEqual({
			signedIn: false,
		});
		expect(account.callbackAttemptID).toBeUndefined();
		expect(accountOf(kernel).getState().deviceSignIn).toMatchObject({
			status: "error",
			error: "Kilo did not name the reconnect attempt.",
			reconnect: true,
		});
	});

	it("settles a typed mismatch even when the follow-up status read fails", async () => {
		const account = new FakeKiloAccount();
		account.managed = { state: "signed_out" };
		const { kernel } = await boot({ account });
		await vi.waitFor(() =>
			expect(accountOf(kernel).getState().managed).toEqual({ state: "signed_out" }),
		);

		const signingIn = accountOf(kernel).methods.signIn(undefined);
		await vi.waitFor(() =>
			expect(accountOf(kernel).getState().deviceSignIn.status).toBe("waiting"),
		);
		account.authStatus = async () => {
			throw new Error("status unavailable");
		};
		account.deny(new ManagedAccountMismatch());

		await expect(signingIn).resolves.toEqual({ signedIn: false });
		expect(accountOf(kernel).getState()).toMatchObject({
			signedIn: false,
			managed: { state: "failed", reason: "account_mismatch" },
			deviceSignIn: {
				status: "error",
				error: "That is a different Kilo account. This device stays disconnected.",
			},
		});
	});

	it("settles Cancel while confirm is held and ignores its late rejection", async () => {
		const account = new FakeKiloAccount();
		account.attemptID = "attempt-deferred";
		account.projection = {
			displayName: "Ada Lovelace",
			account: { email: "ada@example.com", name: "Ada Lovelace" },
			confirmationRequired: true,
		};
		let release!: () => void;
		account.confirmGate = new Promise<void>((resolve) => (release = resolve));
		account.confirmError = new Error("That sign-in is no longer available. Start again.");
		const { kernel } = await boot({ account });
		await vi.waitFor(() => expect(accountOf(kernel).getState().signedIn).toBe(false));

		const reconnecting = accountOf(kernel).methods.signIn(undefined);
		await vi.waitFor(() =>
			expect(accountOf(kernel).getState().deviceSignIn.status).toBe("waiting"),
		);
		account.approve();
		await vi.waitFor(() =>
			expect(accountOf(kernel).getState().deviceSignIn.status).toBe("confirming"),
		);

		const service = accountOf(kernel);
		const confirming = service.methods.confirmSignIn({ attemptID: "attempt-deferred" });
		try {
			await service.methods.confirmSignIn({ attemptID: "attempt-deferred" });
			expect(account.confirmed).toEqual(["attempt-deferred"]);
			const settled = vi.fn();
			void reconnecting.then(settled);
			await service.methods.cancelSignIn(undefined);
			account.attemptID = "attempt-next";
			const next = service.methods.signIn(undefined);
			await vi.waitFor(() => expect(settled).toHaveBeenCalledWith({ signedIn: false }));
			expect(account.cancelled).toEqual(["attempt-deferred"]);
			await vi.waitFor(() => expect(service.getState().deviceSignIn.status).toBe("waiting"));
			account.approve();
			await vi.waitFor(() =>
				expect(service.getState().deviceSignIn).toMatchObject({
					status: "confirming",
					attemptID: "attempt-next",
				}),
			);
			release();
			await confirming;
			expect(service.getState().deviceSignIn).toMatchObject({
				status: "confirming",
				attemptID: "attempt-next",
			});
			await service.methods.cancelSignIn(undefined);
			await expect(next).resolves.toEqual({ signedIn: false });
			expect(account.cancelled).toEqual(["attempt-deferred", "attempt-next"]);
		} finally {
			release();
		}
	});

	it("publishes a managed mismatch after the callback refuses, keeping the failure visible", async () => {
		const account = new FakeKiloAccount();
		account.managed = { state: "signed_out" };
		const { kernel } = await boot({ account });
		await vi.waitFor(() =>
			expect(accountOf(kernel).getState().managed).toEqual({ state: "signed_out" }),
		);

		const signingIn = accountOf(kernel).methods.signIn(undefined);
		await vi.waitFor(() =>
			expect(accountOf(kernel).getState().deviceSignIn.status).toBe("waiting"),
		);
		account.managed = { state: "failed", reason: "account_mismatch" };
		account.deny("That is a different Kilo account. This device stays disconnected.");

		await expect(signingIn).resolves.toEqual({ signedIn: false });
		expect(accountOf(kernel).getState()).toMatchObject({
			signedIn: false,
			managed: { state: "failed", reason: "account_mismatch" },
			deviceSignIn: {
				status: "error",
				error: "That is a different Kilo account. This device stays disconnected.",
			},
		});
	});

	it("surfaces a known account mismatch the CLI reports", async () => {
		const account = new FakeKiloAccount();
		account.managed = { state: "failed", reason: "account_mismatch" };
		const { kernel } = await boot({ account });

		await vi.waitFor(() =>
			expect(accountOf(kernel).getState()).toMatchObject({
				signedIn: false,
				managed: { state: "failed", reason: "account_mismatch" },
			}),
		);
	});

	it("leaves an existing legacy credential without a managed status", async () => {
		const account = new FakeKiloAccount();
		account.authenticated = true;
		const { kernel } = await boot({ account });

		await vi.waitFor(() =>
			expect(accountOf(kernel).getState()).toMatchObject({
				signedIn: true,
				managed: null,
				managedWire: false,
			}),
		);
	});

	it("holds an unknown prior account until the person confirms the exact attempt", async () => {
		const account = new FakeKiloAccount();
		account.attemptID = "attempt-confirm";
		account.projection = {
			displayName: "Ada Lovelace",
			account: { email: "ada@example.com", name: "Ada Lovelace" },
			confirmationRequired: true,
		};
		const { kernel } = await boot({ account });
		await vi.waitFor(() => expect(accountOf(kernel).getState().signedIn).toBe(false));

		const reconnecting = accountOf(kernel).methods.signIn(undefined);
		await vi.waitFor(() =>
			expect(accountOf(kernel).getState().deviceSignIn.status).toBe("waiting"),
		);
		account.approve();

		await vi.waitFor(() =>
			expect(accountOf(kernel).getState()).toMatchObject({
				signedIn: false,
				deviceSignIn: {
					status: "confirming",
					account: { email: "ada@example.com", name: "Ada Lovelace" },
				},
			}),
		);
		expect(account.confirmed).toEqual([]);

		account.managed = { state: "signed_in", displayName: "Ada Lovelace" };
		await accountOf(kernel).methods.confirmSignIn({ attemptID: "attempt-confirm" });

		await expect(reconnecting).resolves.toEqual({ signedIn: true });
		expect(account.confirmed).toEqual(["attempt-confirm"]);
		expect(accountOf(kernel).getState()).toMatchObject({
			signedIn: true,
			profile: PROFILE,
			deviceSignIn: { status: "idle" },
			managed: { state: "signed_in", displayName: "Ada Lovelace" },
		});
	});

	it("ignores a stale window's attempt id", async () => {
		const account = new FakeKiloAccount();
		account.attemptID = "attempt-current";
		account.projection = {
			displayName: "Ada Lovelace",
			account: { email: "ada@example.com", name: null },
			confirmationRequired: true,
		};
		const { kernel } = await boot({ account });
		await vi.waitFor(() => expect(accountOf(kernel).getState().signedIn).toBe(false));

		const signingIn = accountOf(kernel).methods.signIn(undefined);
		await vi.waitFor(() =>
			expect(accountOf(kernel).getState().deviceSignIn.status).toBe("waiting"),
		);
		account.approve();
		await vi.waitFor(() =>
			expect(accountOf(kernel).getState().deviceSignIn).toMatchObject({
				status: "confirming",
				attemptID: "attempt-current",
				account: { email: "ada@example.com" },
			}),
		);

		await accountOf(kernel).methods.confirmSignIn({ attemptID: "attempt-stale" });
		expect(account.confirmed).toEqual([]);
		expect(accountOf(kernel).getState().deviceSignIn.status).toBe("confirming");

		account.managed = { state: "signed_in", displayName: "Ada Lovelace" };
		await accountOf(kernel).methods.confirmSignIn({ attemptID: "attempt-current" });

		await expect(signingIn).resolves.toEqual({ signedIn: true });
		expect(account.confirmed).toEqual(["attempt-current"]);
	});

	it("cancels a held attempt so a late confirmation cannot attach the account", async () => {
		const account = new FakeKiloAccount();
		account.attemptID = "attempt-cancel";
		account.projection = {
			displayName: "Ada Lovelace",
			account: { email: "ada@example.com", name: "Ada Lovelace" },
			confirmationRequired: true,
		};
		const { kernel } = await boot({ account });
		await vi.waitFor(() => expect(accountOf(kernel).getState().signedIn).toBe(false));

		const reconnecting = accountOf(kernel).methods.signIn(undefined);
		await vi.waitFor(() =>
			expect(accountOf(kernel).getState().deviceSignIn.status).toBe("waiting"),
		);
		account.approve();
		await vi.waitFor(() =>
			expect(accountOf(kernel).getState().deviceSignIn.status).toBe("confirming"),
		);

		await accountOf(kernel).methods.cancelSignIn(undefined);

		await expect(reconnecting).resolves.toEqual({ signedIn: false });
		await vi.waitFor(() => expect(account.cancelled).toEqual(["attempt-cancel"]));
		await accountOf(kernel).methods.confirmSignIn({ attemptID: "attempt-cancel" });
		expect(account.confirmed).toEqual([]);
		expect(accountOf(kernel).getState()).toMatchObject({
			signedIn: false,
			deviceSignIn: { status: "idle" },
		});
	});

	it.each(["confirm", "cancel"])(
		"recovers a held initial callback for exact %s",
		async (action) => {
			const account = new FakeKiloAccount();
			account.attemptID = "attempt-initial";
			account.legacyAccount = true;
			account.managed = { state: "signed_out" };
			const projection = {
				displayName: "Ada Lovelace",
				account: { email: "ada@example.com", name: "Ada Lovelace" },
				confirmationRequired: true,
			};
			const callback = vi
				.spyOn(account, "callback")
				.mockImplementationOnce(async () => {
					account.managed = { state: "pending" };
					throw new TypeError("Initial callback connection closed");
				})
				.mockResolvedValueOnce(projection);
			const { kernel, tracked } = await boot({ account });
			const service = accountOf(kernel);
			await vi.waitFor(() => expect(service.getState().managed).toEqual({ state: "signed_out" }));
			const reads = account.authStatusCalls;
			const reconnecting = service.methods.reconnect(undefined);
			await vi.waitFor(() =>
				expect(service.getState()).toMatchObject({
					signedIn: false,
					deviceSignIn: {
						status: "confirming",
						account: projection.account,
						attemptID: "attempt-initial",
						reconnect: true,
					},
				}),
			);
			expect(callback.mock.calls.map(([, attemptID]) => attemptID)).toEqual([
				"attempt-initial",
				"attempt-initial",
			]);
			expect(account.authStatusCalls).toBe(reads);
			expect(account.authorizeOptions).toEqual([{ reconnect: true }]);
			expect(account.confirmed).toEqual([]);
			expect(events(tracked)).not.toContain("kilo.core/logged-in");

			if (action === "confirm") {
				account.authenticated = true;
				account.managed = { state: "signed_in", displayName: projection.displayName };
				await service.methods.confirmSignIn({ attemptID: "attempt-initial" });
				await expect(reconnecting).resolves.toEqual({ signedIn: true });
				expect(account.confirmed).toEqual(["attempt-initial"]);
				expect(service.getState().profile).toEqual(PROFILE);
			} else {
				await service.methods.cancelSignIn(undefined);
				await expect(reconnecting).resolves.toEqual({ signedIn: false });
				await service.methods.confirmSignIn({ attemptID: "attempt-initial" });
				expect(account.cancelled).toEqual(["attempt-initial"]);
				expect(account.confirmed).toEqual([]);
				expect(account.disposed).not.toHaveBeenCalled();
			}
		},
	);

	it("ignores a late initial callback replay after Cancel", async () => {
		const account = new FakeKiloAccount();
		account.attemptID = "attempt-late";
		let release!: (projection: ManagedReconnectProjection) => void;
		const replay = new Promise<ManagedReconnectProjection>((resolve) => (release = resolve));
		const callback = vi
			.spyOn(account, "callback")
			.mockRejectedValueOnce(new TypeError("Initial callback connection closed"))
			.mockImplementationOnce(() => replay);
		const { kernel, tracked } = await boot({ account });
		const service = accountOf(kernel);
		await vi.waitFor(() => expect(service.getState().signedIn).toBe(false));
		const reads = account.authStatusCalls;
		const signingIn = service.methods.signIn(undefined);
		await vi.waitFor(() => expect(callback).toHaveBeenCalledTimes(2));
		await service.methods.cancelSignIn(undefined);
		expect(callback.mock.calls[1]?.[0].aborted).toBe(true);
		release({
			displayName: "Ada Lovelace",
			account: { email: "ada@example.com" },
			confirmationRequired: false,
		});
		await expect(signingIn).resolves.toEqual({ signedIn: false });
		expect(account.cancelled).toEqual(["attempt-late"]);
		expect(account.disposed).not.toHaveBeenCalled();
		expect(account.authStatusCalls).toBe(reads);
		expect(events(tracked)).not.toContain("kilo.core/logged-in");
		expect(service.getState().deviceSignIn).toEqual({ status: "idle" });
	});

	it("keeps exact Cancel available when callback recovery cannot reach the CLI", async () => {
		const account = new FakeKiloAccount();
		account.attemptID = "attempt-unreachable";
		vi.spyOn(account, "callback").mockRejectedValue(new TypeError("Callback connection closed"));
		const cancel = vi
			.spyOn(account, "cancel")
			.mockRejectedValueOnce(new TypeError("Offline"))
			.mockRejectedValueOnce(new TypeError("Still offline"));
		const { kernel } = await boot({ account });
		const service = accountOf(kernel);
		await vi.waitFor(() => expect(service.getState().signedIn).toBe(false));
		const reads = account.authStatusCalls;
		await expect(service.methods.signIn(undefined)).resolves.toEqual({ signedIn: false });
		expect(service.getState().deviceSignIn).toMatchObject({
			status: "error",
			attemptID: "attempt-unreachable",
		});
		await service.methods.signIn(undefined);
		expect(account.authorizeOptions).toEqual([undefined]);
		expect(account.authStatusCalls).toBe(reads);
		await service.methods.cancelSignIn(undefined);
		expect(service.getState().deviceSignIn).toMatchObject({
			status: "error",
			attemptID: "attempt-unreachable",
		});
		await expect(service.methods.signIn(undefined)).resolves.toEqual({ signedIn: false });
		expect(account.authorizeOptions).toEqual([undefined]);
		await service.methods.cancelSignIn(undefined);
		expect(cancel.mock.calls).toEqual([
			["attempt-unreachable"],
			["attempt-unreachable"],
			["attempt-unreachable"],
		]);
		expect(service.getState().deviceSignIn).toEqual({ status: "idle" });
		await expect(service.methods.signIn(undefined)).resolves.toEqual({ signedIn: false });
		expect(account.authorizeOptions).toEqual([undefined, undefined]);
	});

	it("keeps the exact attempt when Cancel overlaps an unacknowledged release", async () => {
		const account = new FakeKiloAccount();
		account.attemptID = "attempt-overlap";
		vi.spyOn(account, "callback").mockRejectedValue(new TypeError("Callback connection closed"));
		let failRelease!: (error: Error) => void;
		const release = new Promise<void>((_, reject) => (failRelease = reject));
		const cancel = vi.spyOn(account, "cancel").mockReturnValueOnce(release);
		const { kernel } = await boot({ account });
		const service = accountOf(kernel);
		await vi.waitFor(() => expect(service.getState().signedIn).toBe(false));
		const signingIn = service.methods.signIn(undefined);
		await vi.waitFor(() => expect(cancel).toHaveBeenCalledOnce());
		const cancelling = service.methods.cancelSignIn(undefined);
		const duplicate = service.methods.signIn(undefined);
		failRelease(new TypeError("Offline"));
		await cancelling;
		await expect(signingIn).resolves.toEqual({ signedIn: false });
		await expect(duplicate).resolves.toEqual({ signedIn: false });
		expect(account.authorizeOptions).toEqual([undefined]);
		expect(cancel.mock.calls).toEqual([["attempt-overlap"]]);
		expect(service.getState().deviceSignIn).toMatchObject({
			status: "error",
			attemptID: "attempt-overlap",
		});
		await service.methods.cancelSignIn(undefined);
		expect(cancel.mock.calls).toEqual([["attempt-overlap"], ["attempt-overlap"]]);
		expect(service.getState().deviceSignIn).toEqual({ status: "idle" });
	});

	it("keeps the same reconnect cancellable when confirm fails before reaching the CLI", async () => {
		const account = new FakeKiloAccount();
		account.attemptID = "attempt-held";
		account.legacyAccount = true;
		account.managed = { state: "signed_out" };
		account.projection = {
			displayName: "Ada Lovelace",
			account: { email: "ada@example.com", name: "Ada Lovelace" },
			confirmationRequired: true,
		};
		account.confirmError = new Error("Connection lost");
		const { kernel } = await boot({ account });
		const service = accountOf(kernel);
		await vi.waitFor(() => expect(service.getState().managed).toEqual({ state: "signed_out" }));

		const reconnecting = service.methods.reconnect(undefined);
		await vi.waitFor(() => expect(service.getState().deviceSignIn.status).toBe("waiting"));
		account.approve();
		account.authenticated = false;
		await vi.waitFor(() => expect(service.getState().deviceSignIn.status).toBe("confirming"));
		const replay = vi.spyOn(account, "callback").mockResolvedValue(account.projection);
		const reads = account.authStatusCalls;

		await service.methods.confirmSignIn({ attemptID: "attempt-held" });
		expect(service.getState().deviceSignIn).toMatchObject({
			status: "confirming",
			attemptID: "attempt-held",
			reconnect: true,
			error: "Connection lost",
		});
		expect(account.authStatusCalls).toBe(reads);
		await service.methods.confirmSignIn({ attemptID: "attempt-held" });
		expect(replay.mock.calls.map(([, attemptID]) => attemptID)).toEqual([
			"attempt-held",
			"attempt-held",
		]);
		expect(account.confirmed).toEqual(["attempt-held", "attempt-held"]);
		expect(account.authorizeOptions).toEqual([{ reconnect: true }]);
		await service.methods.cancelSignIn(undefined);
		await expect(reconnecting).resolves.toEqual({ signedIn: false });
		expect(account.cancelled).toEqual(["attempt-held"]);
	});

	it.each(["A", "B"])("requires proof that A published (active: %s)", async (active) => {
		const account = new FakeKiloAccount();
		account.attemptID = "attempt-a";
		account.legacyAccount = true;
		account.managed = { state: "signed_out" };
		account.projection = {
			displayName: "Ada Lovelace",
			account: { email: "ada@example.com", name: "Ada Lovelace" },
			confirmationRequired: true,
		};
		account.confirmError = new Error("Response lost");
		const { kernel, tracked } = await boot({ account });
		const service = accountOf(kernel);
		await vi.waitFor(() => expect(service.getState().managed).toEqual({ state: "signed_out" }));

		const reconnecting = service.methods.reconnect(undefined);
		await vi.waitFor(() => expect(service.getState().deviceSignIn.status).toBe("waiting"));
		account.approve();
		account.authenticated = false;
		await vi.waitFor(() => expect(service.getState().deviceSignIn.status).toBe("confirming"));
		// The active account looks identical whether A published or B replaced it.
		account.authenticated = true;
		account.managed = { state: "signed_in", displayName: "Ada Lovelace" };
		const activeAttempt = active === "A" ? "attempt-a" : "attempt-b";
		const replay = vi.spyOn(account, "callback").mockImplementationOnce(async (_, attemptID) => {
			if (attemptID !== activeAttempt) throw new Error("Attempt no longer available");
			return {
				displayName: "Ada Lovelace",
				account: { email: "ada@example.com", name: "Ada Lovelace" },
				confirmationRequired: false,
			};
		});
		await service.methods.confirmSignIn({ attemptID: "attempt-a" });
		expect(replay).toHaveBeenCalledExactlyOnceWith(expect.any(AbortSignal), "attempt-a");
		if (active === "A") {
			await expect(reconnecting).resolves.toEqual({ signedIn: true });
			expect(service.getState().profile).toEqual(PROFILE);
			await vi.waitFor(() => expect(events(tracked)).toContain("kilo.core/logged-in"));
		} else {
			await service.methods.refresh(undefined);
			expect(service.getState()).toMatchObject({
				signedIn: true,
				profile: PROFILE,
				deviceSignIn: {
					status: "confirming",
					attemptID: "attempt-a",
					error: "Response lost",
				},
			});
			await service.methods.cancelSignIn(undefined);
			await expect(reconnecting).resolves.toEqual({ signedIn: false });
			expect(account.cancelled).toEqual(["attempt-a"]);
			expect(account.disposed).not.toHaveBeenCalled();
			expect(events(tracked)).not.toContain("kilo.core/logged-in");
		}
		expect(account.confirmed).toEqual(["attempt-a"]);
		expect(account.authorizeOptions).toEqual([{ reconnect: true }]);
	});

	it("shows the external sign-in state after the CLI refuses another sign-in", async () => {
		const account = new FakeKiloAccount();
		account.legacyAccount = true;
		account.managed = { state: "signed_out" };
		account.authorize = async () => {
			account.managed = { state: "pending" };
			throw new ManagedSignInInProgress();
		};
		const { kernel } = await boot({ account });
		const service = accountOf(kernel);
		await vi.waitFor(() => expect(service.getState().managed).toEqual({ state: "signed_out" }));

		await expect(service.methods.reconnect(undefined)).resolves.toEqual({ signedIn: false });
		expect(service.getState()).toMatchObject({
			signedIn: false,
			signInExpired: false,
			managed: { state: "pending" },
			legacyAccount: true,
			deviceSignIn: { status: "idle" },
		});
	});
});

describe("the terms of service", () => {
	it("records acceptance of the current terms and keeps the first acceptance time", async () => {
		let now = 1_000;
		const { kernel, tracked } = await boot({ now: () => now });
		expect(termsOf(kernel).getState()).toEqual({
			version: KILO_TERMS_VERSION,
			accepted: false,
			acceptedAt: null,
		});
		expect(kernel.kernelSdk.context.get(TERMS_ACCEPTED_KEY)).toBe(false);

		await termsOf(kernel).methods.accept({ version: KILO_TERMS_VERSION });
		now = 2_000;
		await termsOf(kernel).methods.accept({ version: KILO_TERMS_VERSION });

		expect(termsOf(kernel).getState()).toEqual({
			version: KILO_TERMS_VERSION,
			accepted: true,
			acceptedAt: 1_000,
		});
		expect(kernel.kernelSdk.context.get(TERMS_ACCEPTED_KEY)).toBe(true);
		await vi.waitFor(() => expect(events(tracked)).toContain("kilo.core/terms-accepted"));
		const accepted = tracked.filter(({ key }) => key === "kilo.core/terms-accepted");
		expect(accepted).toHaveLength(1);
		expect(accepted[0]).toMatchObject({
			name: "Terms Accepted",
			data: {
				termsVersion: KILO_TERMS_VERSION,
				termsUrl: KILO_TERMS_URL,
				$set_once: {
					terms_accepted_at: new Date(1_000).toISOString(),
					terms_version: KILO_TERMS_VERSION,
				},
			},
		});
	});

	it("asks again when the terms change", async () => {
		const storage = createMemoryStorage();
		termsKv(storage).set({ version: "2020-01-01", acceptedAt: 5, linkedAccounts: [] });
		const { kernel } = await boot({ storage });

		expect(termsOf(kernel).getState().accepted).toBe(false);
		expect(kernel.kernelSdk.context.get(TERMS_ACCEPTED_KEY)).toBe(false);
	});

	it("rejects accepting terms other than the current ones", async () => {
		const { kernel } = await boot();

		await expect(termsOf(kernel).methods.accept({ version: "2020-01-01" })).rejects.toMatchObject({
			code: "VALIDATION",
		});
	});

	it("links the acceptance to each signed-in account once, by hash", async () => {
		const account = new FakeKiloAccount();
		account.authenticated = true;
		const { kernel, tracked, storage } = await boot({ account });
		await vi.waitFor(() => expect(accountOf(kernel).getState().signedIn).toBe(true));
		await termsOf(kernel).methods.accept({ version: KILO_TERMS_VERSION });
		await vi.waitFor(() => expect(events(tracked)).toContain("kilo.core/terms-linked"));

		await accountOf(kernel).methods.refresh(undefined);

		const linked = tracked.filter(({ key }) => key === "kilo.core/terms-linked");
		expect(linked).toHaveLength(1);
		expect(linked[0]).toMatchObject({
			name: "Terms Acceptance Linked",
			data: { termsVersion: KILO_TERMS_VERSION, termsUrl: KILO_TERMS_URL },
		});
		const saved = termsKv(storage).snapshot();
		const hash = createHash("sha256").update("kilo-terms:ada@example.com").digest("hex");
		expect(saved.linkedAccounts).toEqual([hash]);
		expect(JSON.stringify(saved)).not.toContain("ada@example.com");
	});

	it("adopts kilo.account's acceptance before origin's, without reporting a new acceptance", async () => {
		const account = { version: KILO_TERMS_VERSION, acceptedAt: 42, linkedAccounts: ["old"] };
		const origin = vi.fn(() =>
			JSON.stringify({ version: KILO_TERMS_VERSION, acceptedAt: 7, linkedAccounts: [] }),
		);
		const { kernel, tracked, storage } = await boot({
			predecessorTerms: [() => JSON.stringify({ ...account, importedFromOrigin: true }), origin],
		});

		expect(termsOf(kernel).getState()).toEqual({
			version: KILO_TERMS_VERSION,
			accepted: true,
			acceptedAt: 42,
		});
		expect(origin).not.toHaveBeenCalled();
		expect(termsKv(storage).snapshot()).toEqual({ ...account, adoptedPredecessors: true });
		expect(kernel.kernelSdk.context.get(TERMS_ACCEPTED_KEY)).toBe(true);
		await termsOf(kernel).methods.accept({ version: KILO_TERMS_VERSION });
		expect(events(tracked)).not.toContain("kilo.core/terms-accepted");

		const later = { version: KILO_TERMS_VERSION, acceptedAt: 99, linkedAccounts: [] };
		const second = await boot({ storage, predecessorTerms: [() => JSON.stringify(later)] });
		expect(termsOf(second.kernel).getState().acceptedAt).toBe(42);
	});

	it("falls back to origin's acceptance when kilo.account saved none", async () => {
		const origin = { version: KILO_TERMS_VERSION, acceptedAt: 7, linkedAccounts: [] };
		const { kernel } = await boot({
			predecessorTerms: [() => null, () => "not json", () => JSON.stringify(origin)],
		});

		expect(termsOf(kernel).getState().acceptedAt).toBe(7);
	});

	it("keeps an acceptance made here over an earlier one", async () => {
		const storage = createMemoryStorage();
		termsKv(storage).set({ version: KILO_TERMS_VERSION, acceptedAt: 1, linkedAccounts: [] });
		const earlier = { version: KILO_TERMS_VERSION, acceptedAt: 42, linkedAccounts: [] };
		const { kernel } = await boot({ storage, predecessorTerms: [() => JSON.stringify(earlier)] });

		expect(termsOf(kernel).getState().acceptedAt).toBe(1);
	});

	it("doesn't link an account kilo.account or origin already linked", async () => {
		// Origin keyed accounts by `userId || email.toLowerCase()`; its session never carried a userId.
		const earlierKey = createHash("sha256").update("kilo-terms:ada@example.com").digest("hex");
		const earlier = { version: KILO_TERMS_VERSION, acceptedAt: 42, linkedAccounts: [earlierKey] };
		const account = new FakeKiloAccount();
		account.authenticated = true;
		const { kernel, tracked } = await boot({
			account,
			predecessorTerms: [() => JSON.stringify(earlier)],
		});

		await vi.waitFor(() => expect(accountOf(kernel).getState().signedIn).toBe(true));
		await accountOf(kernel).methods.refresh(undefined);

		expect(termsOf(kernel).getState().accepted).toBe(true);
		expect(events(tracked)).not.toContain("kilo.core/terms-linked");
	});

	it("tries the earlier acceptance again next launch when it can't be read", async () => {
		const storage = createMemoryStorage();
		const first = await boot({
			storage,
			predecessorTerms: [
				() => {
					throw new Error("EBUSY");
				},
			],
		});
		expect(termsOf(first.kernel).getState().accepted).toBe(false);

		const earlier = { version: KILO_TERMS_VERSION, acceptedAt: 42, linkedAccounts: [] };
		const second = await boot({ storage, predecessorTerms: [() => JSON.stringify(earlier)] });

		expect(termsOf(second.kernel).getState().accepted).toBe(true);
	});
	it("handles KiloServer already in error state when activateAccount runs", async () => {
		const { kernel } = await boot({
			serverFirst: true,
			server: { status: "error", message: "failed to boot" },
		});

		expect(accountOf(kernel).getState().connection).toBe("unavailable");
	});
});

describe("inMemoryTerms", () => {
	it("keeps the terms without touching storage", () => {
		const terms = inMemoryTerms(TermsRecord.empty());

		terms.set({ version: KILO_TERMS_VERSION, acceptedAt: 1 });

		expect(terms.snapshot()).toMatchObject({ version: KILO_TERMS_VERSION, acceptedAt: 1 });
	});
});
