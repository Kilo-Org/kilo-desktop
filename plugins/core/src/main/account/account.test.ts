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
import { AccountService } from "./account-service";
import {
	activateAccount,
	KiloUnauthorizedError,
	type KiloAccountClient,
	type ManagedAuthStatus,
	type PersistedTerms,
} from "./index";
import type { OrganizationStartResult } from "./account-service";
import type { ManagedAccountStatus, ManagedReconnectProjection } from "./managed-errors";
import {
	ACCOUNT_FAILURE_MESSAGES,
	ManagedAccountMismatch,
	ManagedAttemptEnded,
	ManagedAuthorizeFailed,
	ManagedInvalidAuthorizeResponse,
	ManagedInvalidOrganizationStartResponse,
	ManagedOrganizationError,
	ManagedRateLimited,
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
	legacyAccount = false;
	profileResult: KiloProfile | Error = PROFILE;
	readonly disposed = vi.fn(async () => {});
	readonly cancelled: string[] = [];
	readonly confirmed: string[] = [];
	readonly authorizeOptions: ({ reconnect?: boolean } | undefined)[] = [];
	authorizeError: Error | undefined;
	authStatusCalls = 0;
	managed: ManagedAccountStatus | undefined;
	attemptID = "attempt-1";
	expiresAt: number | undefined;
	/** What the managed callback projects; a confirmation still needs `confirm`. */
	projection: ManagedReconnectProjection | undefined;
	confirmError: Error | undefined;
	confirmGate: Promise<void> | undefined;
	/** What a replay of the callback reports after the first call. */
	replayResult: ManagedReconnectProjection | undefined;
	replayError: Error | undefined;
	/** A replay answers with an unreadable body instead of a projection. */
	replayMissing = false;
	callbackCalls = 0;
	callbackAttemptID: string | undefined;
	#approve: ((projection: ManagedReconnectProjection | undefined) => void) | undefined;
	#reject: ((error: Error) => void) | undefined;
	signOutError: Error | undefined;
	cancelError: Error | undefined;
	cancelGate: Promise<void> | undefined;
	readonly orgStartCalls: (string | null)[] = [];
	readonly orgCancelCalls: (string | undefined)[] = [];
	orgStartResult: OrganizationStartResult | Error = { status: "completed" };
	orgCompleteError: Error | undefined;
	#orgApprove: (() => void) | undefined;
	#orgReject: ((error: Error) => void) | undefined;

	async authStatus(): Promise<ManagedAuthStatus> {
		this.authStatusCalls += 1;
		const managed: ManagedAccountStatus =
			this.managed ??
			(this.authenticated
				? { state: "signed_in", displayName: "Ada Lovelace" }
				: { state: "signed_out" });
		return { managed, legacyAccount: this.legacyAccount };
	}
	async profile() {
		if (this.profileResult instanceof Error) throw this.profileResult;
		return this.profileResult;
	}
	async authorize(options?: { reconnect?: boolean }) {
		this.authorizeOptions.push(options);
		if (this.authorizeError) throw this.authorizeError;
		return {
			url: "https://app.kilo.ai/device",
			instructions: "Enter code: ABCD-1234",
			attemptID: this.attemptID,
			...(this.expiresAt === undefined ? {} : { expiresAt: this.expiresAt }),
		};
	}
	callback(signal: AbortSignal, attemptID: string) {
		this.callbackAttemptID = attemptID;
		this.callbackCalls += 1;
		if (this.replayMissing && this.callbackCalls > 1) {
			return Promise.resolve(undefined);
		}
		if (this.replayResult !== undefined && this.callbackCalls > 1) {
			return Promise.resolve(this.replayResult);
		}
		if (this.replayError !== undefined && this.callbackCalls > 1) {
			return Promise.reject(this.replayError);
		}
		return new Promise<ManagedReconnectProjection | undefined>((resolve, reject) => {
			this.#approve = resolve;
			this.#reject = reject;
			signal.addEventListener("abort", () => reject(new Error("aborted")));
		});
	}
	async confirm(attemptID: string) {
		this.confirmed.push(attemptID);
		await this.confirmGate;
		if (this.confirmError) throw this.confirmError;
		const projection = this.projection ?? {
			displayName: "Ada Lovelace",
			account: { email: "ada@example.com", name: "Ada Lovelace" },
			confirmationRequired: false,
		};
		return { ...projection, confirmationRequired: false };
	}
	async cancel(attemptID: string) {
		await this.cancelGate;
		if (this.cancelError) throw this.cancelError;
		this.cancelled.push(attemptID);
	}
	/** The person approves the code in their browser. */
	approve() {
		this.authenticated = true;
		this.#approve?.(this.projection);
	}
	deny(message: string) {
		this.#reject?.(new Error(message));
	}
	failCallback(error: Error) {
		this.#reject?.(error);
	}
	async startOrganization(organizationId: string | null) {
		this.orgStartCalls.push(organizationId);
		if (this.orgStartResult instanceof Error) throw this.orgStartResult;
		return this.orgStartResult;
	}
	completeOrganization(_attemptID: string, signal: AbortSignal) {
		if (this.orgCompleteError) return Promise.reject(this.orgCompleteError);
		return new Promise<void>((resolve, reject) => {
			this.#orgApprove = resolve;
			this.#orgReject = reject;
			signal.addEventListener("abort", () => reject(new Error("aborted")));
		});
	}
	async cancelOrganization(attemptID?: string) {
		this.orgCancelCalls.push(attemptID);
	}
	approveOrganization() {
		this.#orgApprove?.();
	}
	failOrganization(error: Error) {
		this.#orgReject?.(error);
	}
	async signOut() {
		if (this.signOutError) throw this.signOutError;
		this.authenticated = false;
		this.legacyAccount = false;
		this.managed = undefined;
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
	readonly opened: string[];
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
	const opened: string[] = [];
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
							openUrl: (url) => void opened.push(url),
						});
						// Another area provides the server, usually after the account.
						if (!options.serverFirst) provideServer();
						chats = sdk.domainObjects.provide(Chats, () => ({
							initialState: { ready: true, chats: {}, declinedSignInTools: [] },
							methods: {
								refreshPendingWakeups: () => false,
								expirePendingWakeups: () => {},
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
		opened,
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
			attemptID: "attempt-1",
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

	it("reconnects a pre-UTS sign-in and confirms the exact held account", async () => {
		const account = new FakeKiloAccount();
		account.legacyAccount = true;
		account.projection = {
			displayName: "Ada Lovelace",
			account: { email: "ada@example.com", name: "Ada Lovelace" },
			confirmationRequired: true,
		};
		const { kernel, opened } = await boot({ account });
		await vi.waitFor(() => expect(accountOf(kernel).getState().legacyAccount).toBe(true));

		const signingIn = accountOf(kernel).methods.reconnect(undefined);
		await vi.waitFor(() =>
			expect(accountOf(kernel).getState().deviceSignIn).toMatchObject({
				status: "waiting",
				reconnect: true,
				verificationUrl: "https://app.kilo.ai/device",
			}),
		);
		expect(account.authorizeOptions).toEqual([{ reconnect: true }]);
		expect(opened).toEqual(["https://app.kilo.ai/device"]);

		account.approve();
		await vi.waitFor(() =>
			expect(accountOf(kernel).getState().deviceSignIn).toMatchObject({
				status: "confirming",
				attemptID: "attempt-1",
				account: { email: "ada@example.com" },
			}),
		);

		await accountOf(kernel).methods.confirmSignIn({ attemptID: "attempt-1" });
		await expect(signingIn).resolves.toEqual({ signedIn: true });
		expect(account.confirmed).toEqual(["attempt-1"]);
		expect(accountOf(kernel).getState()).toMatchObject({ signedIn: true, profile: PROFILE });
	});

	it("uses the CLI's device deadline for the countdown", async () => {
		const account = new FakeKiloAccount();
		account.expiresAt = Date.now() + 300_000;
		const { kernel } = await boot({ account });
		await vi.waitFor(() => expect(accountOf(kernel).getState().signedIn).toBe(false));

		void accountOf(kernel).methods.signIn(undefined);
		await vi.waitFor(() =>
			expect(accountOf(kernel).getState().deviceSignIn).toMatchObject({ status: "waiting" }),
		);
		const { expiresAt } = accountOf(kernel).getState().deviceSignIn;
		// Published as the CLI's absolute deadline, so a remounted panel can
		// compute the time actually left instead of restarting the interval.
		expect(expiresAt).toBe(account.expiresAt);
	});

	it("keeps sign-out available for an inactive managed grant", async () => {
		const account = new FakeKiloAccount();
		account.managed = { state: "failed", reason: "inactive" };
		const { kernel } = await boot({ account });
		await vi.waitFor(() =>
			expect(accountOf(kernel).getState()).toMatchObject({
				signedIn: false,
				signInExpired: true,
			}),
		);

		await accountOf(kernel).methods.signOut(undefined);

		expect(accountOf(kernel).getState()).toMatchObject({
			signedIn: false,
			signInExpired: false,
			legacyAccount: false,
		});
	});

	it("routes an ordinary sign-in through the reconnect for a legacy account", async () => {
		const account = new FakeKiloAccount();
		account.legacyAccount = true;
		const { kernel } = await boot({ account });
		await vi.waitFor(() => expect(accountOf(kernel).getState().legacyAccount).toBe(true));

		void accountOf(kernel).methods.signIn(undefined);
		await vi.waitFor(() => expect(account.authorizeOptions).toEqual([{ reconnect: true }]));
	});

	it("does not start an ordinary sign-in while the grant is inactive", async () => {
		const account = new FakeKiloAccount();
		account.managed = { state: "failed", reason: "inactive" };
		const { kernel } = await boot({ account });
		await vi.waitFor(() => expect(accountOf(kernel).getState().signInExpired).toBe(true));

		await expect(accountOf(kernel).methods.signIn(undefined)).resolves.toEqual({
			signedIn: false,
		});
		expect(account.authorizeOptions).toEqual([]);
	});

	it("refuses to reconnect an inactive grant, even with a pre-UTS sign-in present", async () => {
		const account = new FakeKiloAccount();
		account.legacyAccount = true;
		account.managed = { state: "failed", reason: "inactive" };
		const { kernel } = await boot({ account });
		await vi.waitFor(() =>
			expect(accountOf(kernel).getState()).toMatchObject({
				legacyAccount: true,
				signInExpired: true,
			}),
		);

		// Only a sign-out clears an inactive grant; a reconnect cannot enroll it.
		await expect(accountOf(kernel).methods.reconnect(undefined)).resolves.toEqual({
			signedIn: false,
		});
		await expect(accountOf(kernel).methods.signIn(undefined)).resolves.toEqual({
			signedIn: false,
		});
		expect(account.authorizeOptions).toEqual([]);
	});

	it("refuses to enroll while a managed sign-out is unfinished", async () => {
		const account = new FakeKiloAccount();
		account.legacyAccount = true;
		account.managed = { state: "failed", reason: "revocation_pending" };
		const { kernel } = await boot({ account });
		await vi.waitFor(() =>
			expect(accountOf(kernel).getState()).toMatchObject({
				signOutError: "Sign-out didn’t finish; retry",
				legacyAccount: true,
			}),
		);

		await expect(accountOf(kernel).methods.signIn(undefined)).resolves.toEqual({
			signedIn: false,
		});
		await expect(accountOf(kernel).methods.reconnect(undefined)).resolves.toEqual({
			signedIn: false,
		});

		expect(account.authorizeOptions).toEqual([]);
	});

	it("exposes sign-out recovery for an inconsistent credential store and blocks sign-in until cleared", async () => {
		const account = new FakeKiloAccount();
		account.managed = { state: "failed", reason: "store_inconsistent" };
		const { kernel } = await boot({ account });
		await vi.waitFor(() =>
			expect(accountOf(kernel).getState()).toMatchObject({
				signedIn: false,
				storeError: {
					reason: "store_inconsistent",
					message: ACCOUNT_FAILURE_MESSAGES.store_inconsistent,
					canSignOut: true,
				},
			}),
		);

		await expect(accountOf(kernel).methods.signIn(undefined)).resolves.toEqual({
			signedIn: false,
		});
		expect(account.authorizeOptions).toEqual([]);

		account.managed = undefined;
		await accountOf(kernel).methods.signOut(undefined);
		expect(accountOf(kernel).getState()).toMatchObject({
			signedIn: false,
			storeError: undefined,
		});
	});

	it("surfaces store_prerequisite_absent on authorize without hiding it after cancel", async () => {
		const account = new FakeKiloAccount();
		const { kernel } = await boot({ account });
		await vi.waitFor(() => expect(accountOf(kernel).getState().signedIn).toBe(false));

		account.authorizeError = new ManagedAuthorizeFailed(
			"store_prerequisite_absent",
			ACCOUNT_FAILURE_MESSAGES.store_prerequisite_absent!,
		);
		await expect(accountOf(kernel).methods.signIn(undefined)).resolves.toEqual({
			signedIn: false,
		});
		expect(accountOf(kernel).getState()).toMatchObject({
			deviceSignIn: {
				status: "error",
				error: ACCOUNT_FAILURE_MESSAGES.store_prerequisite_absent,
			},
			storeError: {
				reason: "store_prerequisite_absent",
				message: ACCOUNT_FAILURE_MESSAGES.store_prerequisite_absent,
				canSignOut: false,
			},
		});

		await accountOf(kernel).methods.cancelSignIn(undefined);
		expect(accountOf(kernel).getState().storeError).toEqual({
			reason: "store_prerequisite_absent",
			message: ACCOUNT_FAILURE_MESSAGES.store_prerequisite_absent,
			canSignOut: false,
		});
	});

	it("re-reads auth status and settles signed in when authorize reports already_signed_in", async () => {
		const account = new FakeKiloAccount();
		const { kernel } = await boot({ account });
		await vi.waitFor(() => expect(accountOf(kernel).getState().signedIn).toBe(false));

		account.authorizeError = new ManagedAuthorizeFailed(
			"already_signed_in",
			ACCOUNT_FAILURE_MESSAGES.already_signed_in!,
		);
		account.authenticated = true;
		await expect(accountOf(kernel).methods.signIn(undefined)).resolves.toEqual({
			signedIn: true,
		});
		expect(accountOf(kernel).getState()).toMatchObject({
			signedIn: true,
			deviceSignIn: { status: "idle" },
		});
	});

	it("switches directly to sign-out recovery when authorize reports store_inconsistent", async () => {
		const account = new FakeKiloAccount();
		const { kernel } = await boot({ account });
		await vi.waitFor(() => expect(accountOf(kernel).getState().signedIn).toBe(false));

		account.authorizeError = new ManagedAuthorizeFailed(
			"store_inconsistent",
			ACCOUNT_FAILURE_MESSAGES.store_inconsistent!,
		);
		await expect(accountOf(kernel).methods.signIn(undefined)).resolves.toEqual({
			signedIn: false,
		});
		expect(accountOf(kernel).getState()).toMatchObject({
			deviceSignIn: { status: "idle" },
			storeError: {
				reason: "store_inconsistent",
				message: ACCOUNT_FAILURE_MESSAGES.store_inconsistent,
				canSignOut: true,
			},
		});
	});

	it("marks the account expired when already_signed_in re-read hits 401 on profile", async () => {
		const account = new FakeKiloAccount();
		const { kernel } = await boot({ account });
		await vi.waitFor(() => expect(accountOf(kernel).getState().signedIn).toBe(false));

		account.authorizeError = new ManagedAuthorizeFailed(
			"already_signed_in",
			ACCOUNT_FAILURE_MESSAGES.already_signed_in!,
		);
		account.authenticated = true;
		account.profileResult = new KiloUnauthorizedError("revoked");
		await expect(accountOf(kernel).methods.signIn(undefined)).resolves.toEqual({
			signedIn: false,
		});
		expect(accountOf(kernel).getState()).toMatchObject({
			signedIn: false,
			signInExpired: true,
			deviceSignIn: { status: "idle" },
		});
	});

	it("clears stale non-signOut storeError on retry and keeps #storeRequiresSignOut synchronized on disconnect", async () => {
		const account = new FakeKiloAccount();
		const { kernel, setServerStatus } = await boot({ account });
		await vi.waitFor(() => expect(accountOf(kernel).getState().signedIn).toBe(false));

		// Non-signOut store error clears when retrying sign-in.
		account.authorizeError = new ManagedAuthorizeFailed(
			"store_unavailable",
			ACCOUNT_FAILURE_MESSAGES.store_unavailable!,
		);
		await accountOf(kernel).methods.signIn(undefined);
		expect(accountOf(kernel).getState().storeError?.reason).toBe("store_unavailable");

		account.authorizeError = new ManagedAttemptEnded("cancelled");
		await accountOf(kernel).methods.signIn(undefined);
		expect(accountOf(kernel).getState().storeError).toBeUndefined();

		// store_inconsistent stays sticky across indeterminate pending reads, and resets on disconnect.
		account.authorizeError = undefined;
		account.managed = { state: "failed", reason: "store_inconsistent" };
		await accountOf(kernel).methods.refresh(undefined);
		account.managed = { state: "pending" };
		await accountOf(kernel).methods.refresh(undefined);
		expect(accountOf(kernel).getState().storeError).toMatchObject({
			reason: "store_inconsistent",
			canSignOut: true,
		});

		// Disconnect clears both storeError and #storeRequiresSignOut so reconnect does not leave sign-in dead.
		setServerStatus({ status: "stopped" });
		expect(accountOf(kernel).getState().storeError).toBeUndefined();
		account.managed = { state: "signed_out" };
		setServerStatus({ status: "ready" });
		await vi.waitFor(() => expect(accountOf(kernel).getState().connection).toBe("connected"));
		const retry = accountOf(kernel).methods.signIn(undefined);
		await vi.waitFor(() => expect(account.authorizeOptions.length).toBeGreaterThan(2));
		await accountOf(kernel).methods.cancelSignIn(undefined);
		await retry;
	});

	it("transitions to sign-out recovery and cancels held attempt when callback fails with store_inconsistent", async () => {
		const account = new FakeKiloAccount();
		const { kernel } = await boot({ account });
		await vi.waitFor(() => expect(accountOf(kernel).getState().signedIn).toBe(false));

		const pending = accountOf(kernel).methods.signIn(undefined);
		await vi.waitFor(() =>
			expect(accountOf(kernel).getState().deviceSignIn.status).toBe("waiting"),
		);
		account.failCallback(
			new ManagedAuthorizeFailed(
				"store_inconsistent",
				ACCOUNT_FAILURE_MESSAGES.store_inconsistent!,
			),
		);
		await expect(pending).resolves.toEqual({ signedIn: false });
		expect(accountOf(kernel).getState()).toMatchObject({
			deviceSignIn: { status: "idle" },
			storeError: { reason: "store_inconsistent", canSignOut: true },
		});
		await vi.waitFor(() => expect(account.cancelled).toContain(account.attemptID));
	});

	it("does not authorize after a lost attempt unless the CLI reads as plain signed out", async () => {
		const cases: readonly {
			readonly label: string;
			readonly read: () => Promise<ManagedAuthStatus>;
		}[] = [
			{
				label: "an inactive grant",
				read: async () => ({
					managed: { state: "failed", reason: "inactive" },
					legacyAccount: false,
				}),
			},
			{
				label: "a revocation fence",
				read: async () => ({
					managed: { state: "failed", reason: "revocation_pending" },
					legacyAccount: false,
				}),
			},
			{
				label: "a pending attempt",
				read: async () => ({ managed: { state: "pending" }, legacyAccount: false }),
			},
			{
				label: "an unreadable reply",
				read: async () => {
					throw new Error("offline");
				},
			},
		];
		for (const { label, read } of cases) {
			const account = new FakeKiloAccount();
			const { kernel } = await boot({ account });
			await vi.waitFor(() => expect(accountOf(kernel).getState().signedIn).toBe(false));

			const first = accountOf(kernel).methods.signIn(undefined);
			await vi.waitFor(() =>
				expect(accountOf(kernel).getState().deviceSignIn.status).toBe("waiting"),
			);
			account.deny("socket hang up");
			await expect(first).resolves.toEqual({ signedIn: false });

			account.authStatus = read;
			await expect(accountOf(kernel).methods.signIn(undefined)).resolves.toEqual({
				signedIn: false,
			});
			expect(account.authorizeOptions, label).toHaveLength(1);
			await accountOf(kernel).methods.cancelSignIn(undefined);
		}
	});

	it("reconnects when the read after a lost attempt finds a pre-UTS sign-in", async () => {
		const account = new FakeKiloAccount();
		const { kernel } = await boot({ account });
		await vi.waitFor(() => expect(accountOf(kernel).getState().signedIn).toBe(false));

		const first = accountOf(kernel).methods.signIn(undefined);
		await vi.waitFor(() =>
			expect(accountOf(kernel).getState().deviceSignIn.status).toBe("waiting"),
		);
		account.deny("socket hang up");
		await expect(first).resolves.toEqual({ signedIn: false });

		// The CLI's own fresh read owns the marker, so the retry reconnects.
		account.legacyAccount = true;
		void accountOf(kernel).methods.signIn(undefined);
		await vi.waitFor(() => expect(account.authorizeOptions).toHaveLength(2));
		expect(account.authorizeOptions[1]).toEqual({ reconnect: true });
		await vi.waitFor(() =>
			expect(accountOf(kernel).getState().deviceSignIn).toMatchObject({
				status: "waiting",
				reconnect: true,
			}),
		);
		await accountOf(kernel).methods.cancelSignIn(undefined);
	});

	it("starts the sign-in the fresh read names, not the stale attempt's reconnect", async () => {
		const account = new FakeKiloAccount();
		account.legacyAccount = true;
		const { kernel } = await boot({ account });
		await vi.waitFor(() => expect(accountOf(kernel).getState().legacyAccount).toBe(true));

		const reconnect = accountOf(kernel).methods.reconnect(undefined);
		await vi.waitFor(() =>
			expect(accountOf(kernel).getState().deviceSignIn.status).toBe("waiting"),
		);
		expect(account.authorizeOptions).toEqual([{ reconnect: true }]);
		account.deny("socket hang up");
		await expect(reconnect).resolves.toEqual({ signedIn: false });

		// The CLI no longer holds the pre-UTS entry, so the retry is an ordinary
		// sign-in even though the abandoned attempt was a reconnect.
		account.legacyAccount = false;
		void accountOf(kernel).methods.reconnect(undefined);
		await vi.waitFor(() => expect(account.authorizeOptions).toHaveLength(2));
		expect(account.authorizeOptions[1]).toBeUndefined();
		await vi.waitFor(() =>
			expect(accountOf(kernel).getState().deviceSignIn.status).toBe("waiting"),
		);
		await accountOf(kernel).methods.cancelSignIn(undefined);
	});

	it("keeps a reconcile after an unreadable retry, settling a committed sign-in without authorizing", async () => {
		const account = new FakeKiloAccount();
		const { kernel } = await boot({ account });
		await vi.waitFor(() => expect(accountOf(kernel).getState().signedIn).toBe(false));

		const first = accountOf(kernel).methods.signIn(undefined);
		await vi.waitFor(() =>
			expect(accountOf(kernel).getState().deviceSignIn.status).toBe("waiting"),
		);
		account.deny("socket hang up");
		await expect(first).resolves.toEqual({ signedIn: false });

		// The retry ends the lost attempt, but the account read is unreadable.
		const read = account.authStatus.bind(account);
		account.authStatus = async () => {
			throw new Error("offline");
		};
		await expect(accountOf(kernel).methods.signIn(undefined)).resolves.toEqual({
			signedIn: false,
		});
		expect(account.cancelled).toEqual(["attempt-1"]);
		expect(accountOf(kernel).getState().deviceSignIn).toEqual({
			status: "error",
			error: "Could not verify the account status. Try again.",
		});

		// The CLI committed the sign-in before its reply was lost; the next
		// attempt proves it with a read instead of authorizing blindly.
		account.authStatus = read;
		account.authenticated = true;
		await expect(accountOf(kernel).methods.signIn(undefined)).resolves.toEqual({
			signedIn: true,
		});
		expect(account.authorizeOptions).toHaveLength(1);
		expect(accountOf(kernel).getState()).toMatchObject({
			signedIn: true,
			profile: PROFILE,
			deviceSignIn: { status: "idle" },
		});
	});

	it("authorizes only once an unreadable retry re-reads a plain signed-out CLI", async () => {
		const account = new FakeKiloAccount();
		const { kernel } = await boot({ account });
		await vi.waitFor(() => expect(accountOf(kernel).getState().signedIn).toBe(false));

		const first = accountOf(kernel).methods.signIn(undefined);
		await vi.waitFor(() =>
			expect(accountOf(kernel).getState().deviceSignIn.status).toBe("waiting"),
		);
		account.deny("socket hang up");
		await expect(first).resolves.toEqual({ signedIn: false });

		const read = account.authStatus.bind(account);
		account.authStatus = async () => {
			throw new Error("offline");
		};
		await expect(accountOf(kernel).methods.signIn(undefined)).resolves.toEqual({
			signedIn: false,
		});
		expect(account.authorizeOptions).toHaveLength(1);

		account.authStatus = read;
		void accountOf(kernel).methods.signIn(undefined);
		await vi.waitFor(() => expect(account.authorizeOptions).toHaveLength(2));
		await vi.waitFor(() =>
			expect(accountOf(kernel).getState().deviceSignIn.status).toBe("waiting"),
		);
		await accountOf(kernel).methods.cancelSignIn(undefined);
	});

	it("keeps the reconcile guard across a CLI restart while the startup read is pending", async () => {
		const account = new FakeKiloAccount();
		const { kernel, setServerStatus } = await boot({ account });
		await vi.waitFor(() => expect(accountOf(kernel).getState().signedIn).toBe(false));

		const first = accountOf(kernel).methods.signIn(undefined);
		await vi.waitFor(() =>
			expect(accountOf(kernel).getState().deviceSignIn.status).toBe("waiting"),
		);
		account.deny("socket hang up");
		await expect(first).resolves.toEqual({ signedIn: false });

		const read = account.authStatus.bind(account);
		account.authStatus = async () => {
			throw new Error("offline");
		};
		await expect(accountOf(kernel).methods.signIn(undefined)).resolves.toEqual({
			signedIn: false,
		});
		expect(account.authorizeOptions).toHaveLength(1);

		// Restart the CLI while the startup auth-status read is still held; the
		// committed durable grant must be reconciled before any fresh authorize.
		setServerStatus({ status: "starting" });
		await vi.waitFor(() => expect(accountOf(kernel).getState().connection).toBe("pending"));

		account.authenticated = true;
		let releaseReads!: () => void;
		const heldReads = new Promise<void>((resolve) => {
			releaseReads = resolve;
		});
		let pendingReads = 0;
		account.authStatus = async () => {
			pendingReads += 1;
			await heldReads;
			return read();
		};

		setServerStatus({ status: "ready", version: "7.8.27" });
		await vi.waitFor(() => expect(pendingReads).toBe(1));

		const retry = accountOf(kernel).methods.signIn(undefined);
		await vi.waitFor(() => expect(pendingReads).toBe(2));
		expect(account.authorizeOptions).toHaveLength(1);

		releaseReads();
		await expect(retry).resolves.toEqual({ signedIn: true });
		expect(account.authorizeOptions).toHaveLength(1);
		expect(accountOf(kernel).getState()).toMatchObject({
			signedIn: true,
			profile: PROFILE,
			deviceSignIn: { status: "idle" },
		});
	});

	it("leaves the confirmation screen when the attempt has expired", async () => {
		const account = new FakeKiloAccount();
		account.legacyAccount = true;
		account.projection = {
			displayName: "Ada Lovelace",
			account: { email: "ada@example.com", name: "Ada Lovelace" },
			confirmationRequired: true,
		};
		const { kernel } = await boot({ account });
		await vi.waitFor(() => expect(accountOf(kernel).getState().legacyAccount).toBe(true));

		const signingIn = accountOf(kernel).methods.reconnect(undefined);
		await vi.waitFor(() =>
			expect(accountOf(kernel).getState().deviceSignIn.status).toBe("waiting"),
		);
		account.approve();
		await vi.waitFor(() =>
			expect(accountOf(kernel).getState().deviceSignIn.status).toBe("confirming"),
		);
		account.confirmError = new ManagedAttemptEnded("expired");

		await accountOf(kernel).methods.confirmSignIn({ attemptID: "attempt-1" });

		await expect(signingIn).resolves.toEqual({ signedIn: false });
		expect(accountOf(kernel).getState().deviceSignIn).toEqual({
			status: "error",
			reconnect: true,
			error: "This sign-in attempt expired.",
		});
	});

	it("ignores Cancel while a confirm request is in flight", async () => {
		const account = new FakeKiloAccount();
		account.legacyAccount = true;
		account.projection = {
			displayName: "Ada Lovelace",
			account: { email: "ada@example.com", name: "Ada Lovelace" },
			confirmationRequired: true,
		};
		let release!: () => void;
		account.confirmGate = new Promise<void>((resolve) => (release = resolve));
		const { kernel } = await boot({ account });
		await vi.waitFor(() => expect(accountOf(kernel).getState().legacyAccount).toBe(true));

		const signingIn = accountOf(kernel).methods.reconnect(undefined);
		await vi.waitFor(() =>
			expect(accountOf(kernel).getState().deviceSignIn.status).toBe("waiting"),
		);
		account.approve();
		await vi.waitFor(() =>
			expect(accountOf(kernel).getState().deviceSignIn.status).toBe("confirming"),
		);

		void accountOf(kernel).methods.confirmSignIn({ attemptID: "attempt-1" });
		await vi.waitFor(() =>
			expect(accountOf(kernel).getState().deviceSignIn).toMatchObject({ busy: true }),
		);

		await accountOf(kernel).methods.cancelSignIn(undefined);
		expect(accountOf(kernel).getState().deviceSignIn.status).toBe("confirming");
		expect(account.cancelled).toEqual([]);

		release();
		await expect(signingIn).resolves.toEqual({ signedIn: true });
	});

	it("treats an ambiguous confirm reply as committed when the attempt replays", async () => {
		const account = new FakeKiloAccount();
		account.legacyAccount = true;
		account.projection = {
			displayName: "Ada Lovelace",
			account: { email: "ada@example.com", name: "Ada Lovelace" },
			confirmationRequired: true,
		};
		account.replayResult = { ...account.projection, confirmationRequired: false };
		account.confirmError = new Error("socket hang up");
		const { kernel } = await boot({ account });
		await vi.waitFor(() => expect(accountOf(kernel).getState().legacyAccount).toBe(true));

		const signingIn = accountOf(kernel).methods.reconnect(undefined);
		await vi.waitFor(() =>
			expect(accountOf(kernel).getState().deviceSignIn.status).toBe("waiting"),
		);
		account.approve();
		await vi.waitFor(() =>
			expect(accountOf(kernel).getState().deviceSignIn.status).toBe("confirming"),
		);

		await accountOf(kernel).methods.confirmSignIn({ attemptID: "attempt-1" });

		await expect(signingIn).resolves.toEqual({ signedIn: true });
		expect(account.callbackCalls).toBe(2);
		expect(accountOf(kernel).getState()).toMatchObject({
			signedIn: true,
			deviceSignIn: { status: "idle" },
		});
	});

	it("keeps the attempt for retry when a lost confirm cannot be reconciled", async () => {
		const account = new FakeKiloAccount();
		account.legacyAccount = true;
		account.projection = {
			displayName: "Ada Lovelace",
			account: { email: "ada@example.com", name: "Ada Lovelace" },
			confirmationRequired: true,
		};
		account.replayError = new Error("still offline");
		account.confirmError = new Error("socket hang up");
		const { kernel } = await boot({ account });
		await vi.waitFor(() => expect(accountOf(kernel).getState().legacyAccount).toBe(true));

		void accountOf(kernel).methods.reconnect(undefined);
		await vi.waitFor(() =>
			expect(accountOf(kernel).getState().deviceSignIn.status).toBe("waiting"),
		);
		account.approve();
		await vi.waitFor(() =>
			expect(accountOf(kernel).getState().deviceSignIn.status).toBe("confirming"),
		);

		await accountOf(kernel).methods.confirmSignIn({ attemptID: "attempt-1" });

		expect(accountOf(kernel).getState().deviceSignIn).toMatchObject({
			status: "confirming",
			attemptID: "attempt-1",
			busy: false,
			error: "socket hang up",
		});
		await accountOf(kernel).methods.cancelSignIn(undefined);
	});

	it("does not treat an unreadable replay or generic sign-in as this attempt's proof", async () => {
		const account = new FakeKiloAccount();
		account.legacyAccount = true;
		account.projection = {
			displayName: "Ada Lovelace",
			account: { email: "ada@example.com", name: "Ada Lovelace" },
			confirmationRequired: true,
		};
		account.replayMissing = true;
		account.confirmError = new Error("socket hang up");
		const { kernel } = await boot({ account });
		await vi.waitFor(() => expect(accountOf(kernel).getState().legacyAccount).toBe(true));

		void accountOf(kernel).methods.reconnect(undefined);
		await vi.waitFor(() =>
			expect(accountOf(kernel).getState().deviceSignIn.status).toBe("waiting"),
		);
		account.approve();
		// The generic auth status says signed in; that is not proof for this attempt.
		await vi.waitFor(() =>
			expect(accountOf(kernel).getState().deviceSignIn.status).toBe("confirming"),
		);

		await accountOf(kernel).methods.confirmSignIn({ attemptID: "attempt-1" });

		expect(accountOf(kernel).getState()).toMatchObject({
			signedIn: false,
			deviceSignIn: {
				status: "confirming",
				attemptID: "attempt-1",
				busy: false,
				error: "socket hang up",
			},
		});
		await accountOf(kernel).methods.cancelSignIn(undefined);
	});

	it("keeps a lost initial callback cancellable on the server", async () => {
		const account = new FakeKiloAccount();
		const { kernel } = await boot({ account });
		await vi.waitFor(() => expect(accountOf(kernel).getState().signedIn).toBe(false));

		const signingIn = accountOf(kernel).methods.signIn(undefined);
		await vi.waitFor(() =>
			expect(accountOf(kernel).getState().deviceSignIn.status).toBe("waiting"),
		);
		account.deny("socket hang up");

		await expect(signingIn).resolves.toEqual({ signedIn: false });
		expect(accountOf(kernel).getState().deviceSignIn).toMatchObject({
			status: "error",
			error: "socket hang up",
			attemptID: "attempt-1",
		});

		await accountOf(kernel).methods.cancelSignIn(undefined);

		expect(account.cancelled).toEqual(["attempt-1"]);
		expect(accountOf(kernel).getState().deviceSignIn).toEqual({ status: "idle" });
	});

	it("cancels a lost attempt before starting another one", async () => {
		const account = new FakeKiloAccount();
		const { kernel } = await boot({ account });
		await vi.waitFor(() => expect(accountOf(kernel).getState().signedIn).toBe(false));

		const first = accountOf(kernel).methods.signIn(undefined);
		await vi.waitFor(() =>
			expect(accountOf(kernel).getState().deviceSignIn.status).toBe("waiting"),
		);
		account.deny("socket hang up");
		await expect(first).resolves.toEqual({ signedIn: false });
		expect(account.cancelled).toEqual([]);

		void accountOf(kernel).methods.signIn(undefined);

		await vi.waitFor(() => expect(account.cancelled).toEqual(["attempt-1"]));
		await vi.waitFor(() => expect(account.authorizeOptions).toHaveLength(2));
		await accountOf(kernel).methods.cancelSignIn(undefined);
	});

	it("transitions to signed in when a lost callback had already committed", async () => {
		const account = new FakeKiloAccount();
		const { kernel, tracked } = await boot({ account });
		await vi.waitFor(() => expect(accountOf(kernel).getState().signedIn).toBe(false));

		const first = accountOf(kernel).methods.signIn(undefined);
		await vi.waitFor(() =>
			expect(accountOf(kernel).getState().deviceSignIn.status).toBe("waiting"),
		);
		account.deny("socket hang up");
		await expect(first).resolves.toEqual({ signedIn: false });
		// The CLI committed the sign-in before its reply was lost.
		account.authenticated = true;

		await expect(accountOf(kernel).methods.signIn(undefined)).resolves.toEqual({
			signedIn: true,
		});

		expect(account.authorizeOptions).toHaveLength(1);
		expect(account.cancelled).toEqual(["attempt-1"]);
		expect(accountOf(kernel).getState()).toMatchObject({
			signedIn: true,
			profile: PROFILE,
			deviceSignIn: { status: "idle" },
		});
		// A sign-in this flow cannot prove is not reported as an app login.
		expect(events(tracked)).not.toContain("kilo.core/logged-in");
	});

	it("keeps the attempt and reports a failed cancel instead of starting again", async () => {
		const account = new FakeKiloAccount();
		const { kernel } = await boot({ account });
		await vi.waitFor(() => expect(accountOf(kernel).getState().signedIn).toBe(false));

		const first = accountOf(kernel).methods.signIn(undefined);
		await vi.waitFor(() =>
			expect(accountOf(kernel).getState().deviceSignIn.status).toBe("waiting"),
		);
		account.deny("socket hang up");
		await expect(first).resolves.toEqual({ signedIn: false });

		account.cancelError = new Error("cancel failed");
		void accountOf(kernel).methods.signIn(undefined);

		await vi.waitFor(() =>
			expect(accountOf(kernel).getState().deviceSignIn).toMatchObject({
				status: "error",
				attemptID: "attempt-1",
				error: "cancel failed",
			}),
		);
		expect(account.authorizeOptions).toHaveLength(1);
	});

	it("bails out of a retry when Cancel advances the flow during the cancel", async () => {
		const account = new FakeKiloAccount();
		const { kernel } = await boot({ account });
		await vi.waitFor(() => expect(accountOf(kernel).getState().signedIn).toBe(false));

		const first = accountOf(kernel).methods.signIn(undefined);
		await vi.waitFor(() =>
			expect(accountOf(kernel).getState().deviceSignIn.status).toBe("waiting"),
		);
		account.deny("socket hang up");
		await expect(first).resolves.toEqual({ signedIn: false });

		let release!: () => void;
		account.cancelGate = new Promise<void>((resolve) => (release = resolve));
		void accountOf(kernel).methods.signIn(undefined);
		void accountOf(kernel).methods.cancelSignIn(undefined);
		release();

		await vi.waitFor(() => expect(accountOf(kernel).getState().deviceSignIn.status).toBe("idle"));
		expect(account.authorizeOptions).toHaveLength(1);
	});

	it("keeps the confirmation until the CLI confirms a cancel", async () => {
		const account = new FakeKiloAccount();
		account.legacyAccount = true;
		account.projection = {
			displayName: "Ada Lovelace",
			account: { email: "ada@example.com", name: "Ada Lovelace" },
			confirmationRequired: true,
		};
		let release!: () => void;
		account.cancelGate = new Promise<void>((resolve) => (release = resolve));
		const { kernel } = await boot({ account });
		await vi.waitFor(() => expect(accountOf(kernel).getState().legacyAccount).toBe(true));

		const signingIn = accountOf(kernel).methods.reconnect(undefined);
		await vi.waitFor(() =>
			expect(accountOf(kernel).getState().deviceSignIn.status).toBe("waiting"),
		);
		account.approve();
		await vi.waitFor(() =>
			expect(accountOf(kernel).getState().deviceSignIn.status).toBe("confirming"),
		);

		accountOf(kernel).methods.cancelSignIn(undefined);
		await vi.waitFor(() =>
			expect(accountOf(kernel).getState().deviceSignIn).toMatchObject({
				status: "confirming",
				busy: true,
				attemptID: "attempt-1",
			}),
		);
		expect(account.cancelled).toEqual([]);

		release();
		await expect(signingIn).resolves.toEqual({ signedIn: false });
		expect(account.cancelled).toEqual(["attempt-1"]);
		expect(accountOf(kernel).getState().deviceSignIn).toEqual({ status: "idle" });
	});

	it("keeps the confirmation and attempt when the confirm-cancel fails", async () => {
		const account = new FakeKiloAccount();
		account.legacyAccount = true;
		account.projection = {
			displayName: "Ada Lovelace",
			account: { email: "ada@example.com", name: "Ada Lovelace" },
			confirmationRequired: true,
		};
		account.cancelError = new Error("cancel failed");
		const { kernel } = await boot({ account });
		await vi.waitFor(() => expect(accountOf(kernel).getState().legacyAccount).toBe(true));

		const signingIn = accountOf(kernel).methods.reconnect(undefined);
		await vi.waitFor(() =>
			expect(accountOf(kernel).getState().deviceSignIn.status).toBe("waiting"),
		);
		account.approve();
		await vi.waitFor(() =>
			expect(accountOf(kernel).getState().deviceSignIn.status).toBe("confirming"),
		);

		accountOf(kernel).methods.cancelSignIn(undefined);

		await vi.waitFor(() =>
			expect(accountOf(kernel).getState().deviceSignIn).toMatchObject({
				status: "confirming",
				busy: false,
				attemptID: "attempt-1",
				error: "cancel failed",
			}),
		);
		expect(account.cancelled).toEqual([]);

		account.cancelError = undefined;
		accountOf(kernel).methods.cancelSignIn(undefined);
		await expect(signingIn).resolves.toEqual({ signedIn: false });
		expect(account.cancelled).toEqual(["attempt-1"]);
	});

	it("refreshes to the CLI's state after a confirm-cancel without attributing the sign-in", async () => {
		const account = new FakeKiloAccount();
		account.legacyAccount = true;
		account.projection = {
			displayName: "Ada Lovelace",
			account: { email: "ada@example.com", name: "Ada Lovelace" },
			confirmationRequired: true,
		};
		const { kernel, tracked } = await boot({ account });
		await vi.waitFor(() => expect(accountOf(kernel).getState().legacyAccount).toBe(true));

		const signingIn = accountOf(kernel).methods.reconnect(undefined);
		await vi.waitFor(() =>
			expect(accountOf(kernel).getState().deviceSignIn.status).toBe("waiting"),
		);
		account.approve();
		await vi.waitFor(() =>
			expect(accountOf(kernel).getState().deviceSignIn.status).toBe("confirming"),
		);

		accountOf(kernel).methods.cancelSignIn(undefined);

		await expect(signingIn).resolves.toEqual({ signedIn: false });
		await vi.waitFor(() =>
			expect(accountOf(kernel).getState()).toMatchObject({
				signedIn: true,
				profile: PROFILE,
				deviceSignIn: { status: "idle" },
			}),
		);
		expect(events(tracked)).not.toContain("kilo.core/logged-in");
	});

	it("settles a held confirmation when disposed during a busy confirm or failed cancel", async () => {
		const busyAccount = new FakeKiloAccount();
		busyAccount.legacyAccount = true;
		busyAccount.projection = {
			displayName: "Ada Lovelace",
			account: { email: "ada@example.com", name: "Ada Lovelace" },
			confirmationRequired: true,
		};
		let releaseConfirm!: () => void;
		busyAccount.confirmGate = new Promise<void>((resolve) => (releaseConfirm = resolve));
		busyAccount.confirmError = new Error("socket hang up");
		busyAccount.replayError = new Error("still offline");
		const busyService = new AccountService({
			client: () => busyAccount,
			onChange: () => undefined,
			onSignedIn: () => undefined,
			onSignedOut: () => undefined,
			focusApp: () => undefined,
			openUrl: () => undefined,
		});
		busyService.setConnection("connected");
		await vi.waitFor(() => expect(busyService.state.legacyAccount).toBe(true));

		const busyReconnect = busyService.reconnect();
		await vi.waitFor(() => expect(busyService.state.deviceSignIn.status).toBe("waiting"));
		busyAccount.approve();
		await vi.waitFor(() => expect(busyService.state.deviceSignIn.status).toBe("confirming"));

		const confirming = busyService.confirmSignIn("attempt-1");
		await vi.waitFor(() => expect(busyService.state.deviceSignIn.busy).toBe(true));
		busyService.dispose();
		releaseConfirm();
		await confirming;
		await expect(busyReconnect).resolves.toEqual({ signedIn: false });

		const failedCancelAccount = new FakeKiloAccount();
		failedCancelAccount.legacyAccount = true;
		failedCancelAccount.projection = {
			displayName: "Ada Lovelace",
			account: { email: "ada@example.com", name: "Ada Lovelace" },
			confirmationRequired: true,
		};
		failedCancelAccount.cancelError = new Error("cancel failed");
		const failedCancelService = new AccountService({
			client: () => failedCancelAccount,
			onChange: () => undefined,
			onSignedIn: () => undefined,
			onSignedOut: () => undefined,
			focusApp: () => undefined,
			openUrl: () => undefined,
		});
		failedCancelService.setConnection("connected");
		await vi.waitFor(() => expect(failedCancelService.state.legacyAccount).toBe(true));

		const cancelReconnect = failedCancelService.reconnect();
		await vi.waitFor(() => expect(failedCancelService.state.deviceSignIn.status).toBe("waiting"));
		failedCancelAccount.approve();
		await vi.waitFor(() =>
			expect(failedCancelService.state.deviceSignIn.status).toBe("confirming"),
		);
		failedCancelService.dispose();
		await expect(cancelReconnect).resolves.toEqual({ signedIn: false });
	});

	it("handles a synchronous cancel during the confirming state publish without wedging", async () => {
		const account = new FakeKiloAccount();
		account.legacyAccount = true;
		account.projection = {
			displayName: "Ada Lovelace",
			account: { email: "ada@example.com", name: "Ada Lovelace" },
			confirmationRequired: true,
		};
		let cancelledOnce = false;
		const service = new AccountService({
			client: () => account,
			onChange: (state) => {
				if (state.deviceSignIn.status === "confirming" && !cancelledOnce) {
					cancelledOnce = true;
					service.cancelSignIn();
				}
			},
			onSignedIn: () => undefined,
			onSignedOut: () => undefined,
			focusApp: () => undefined,
			openUrl: () => undefined,
		});
		service.setConnection("connected");
		await vi.waitFor(() => expect(service.state.legacyAccount).toBe(true));

		const signingIn = service.reconnect();
		await vi.waitFor(() => expect(service.state.deviceSignIn.status).toBe("waiting"));
		account.approve();

		await expect(signingIn).resolves.toEqual({ signedIn: false });
		expect(account.cancelled).toEqual(["attempt-1"]);
		expect(service.state.deviceSignIn).toEqual({ status: "idle" });
	});

	it("retains and cancels a late-authorized attempt when its background cancel fails", async () => {
		const account = new FakeKiloAccount();
		let release!: (value: { url: string; instructions: string; attemptID: string }) => void;
		const defaultAuthorize = account.authorize.bind(account);
		account.authorize = () => new Promise((resolve) => (release = resolve));
		account.cancelError = new Error("cancel failed");
		const { kernel } = await boot({ account });
		await vi.waitFor(() => expect(accountOf(kernel).getState().signedIn).toBe(false));

		const first = accountOf(kernel).methods.signIn(undefined);
		await vi.waitFor(() =>
			expect(accountOf(kernel).getState().deviceSignIn.status).toBe("initiating"),
		);
		await accountOf(kernel).methods.cancelSignIn(undefined);
		release({
			url: "https://app.kilo.ai/device",
			instructions: "code: ABCD-1234",
			attemptID: "attempt-late",
		});
		await expect(first).resolves.toEqual({ signedIn: false });

		// Restore normal authorize; the next sign-in must still try to cancel
		// `attempt-late` first and keep it cancellable if cancel keeps failing.
		account.authorize = defaultAuthorize;
		await expect(accountOf(kernel).methods.signIn(undefined)).resolves.toEqual({
			signedIn: false,
		});
		expect(account.authorizeOptions).toEqual([]);
		expect(accountOf(kernel).getState().deviceSignIn).toMatchObject({
			status: "error",
			attemptID: "attempt-late",
			error: "cancel failed",
		});

		// Once cancel succeeds, retry clears the late attempt and authorizes cleanly.
		account.cancelError = undefined;
		void accountOf(kernel).methods.signIn(undefined);
		await vi.waitFor(() => expect(account.cancelled).toEqual(["attempt-late"]));
		await vi.waitFor(() => expect(account.authorizeOptions).toHaveLength(1));
		await accountOf(kernel).methods.cancelSignIn(undefined);
	});

	it("does not report a verification error when a concurrent refresh supersedes a reconcile read", async () => {
		const account = new FakeKiloAccount();
		const { kernel } = await boot({ account });
		await vi.waitFor(() => expect(accountOf(kernel).getState().signedIn).toBe(false));

		const first = accountOf(kernel).methods.signIn(undefined);
		await vi.waitFor(() =>
			expect(accountOf(kernel).getState().deviceSignIn.status).toBe("waiting"),
		);
		account.deny("socket hang up");
		await expect(first).resolves.toEqual({ signedIn: false });

		const defaultRead = account.authStatus.bind(account);
		let releaseReconcileRead!: () => void;
		let readCount = 0;
		account.authStatus = async () => {
			readCount += 1;
			if (readCount === 1) {
				await new Promise<void>((resolve) => (releaseReconcileRead = resolve));
			}
			return defaultRead();
		};

		const retry = accountOf(kernel).methods.signIn(undefined);
		await vi.waitFor(() => expect(readCount).toBe(1));
		// A concurrent refresh starts and completes cleanly while the reconcile read is held.
		await accountOf(kernel).methods.refresh(undefined);
		expect(readCount).toBe(2);
		releaseReconcileRead();

		await vi.waitFor(() =>
			expect(accountOf(kernel).getState().deviceSignIn.status).toBe("waiting"),
		);
		expect(account.authorizeOptions).toHaveLength(2);
		await accountOf(kernel).methods.cancelSignIn(undefined);
		await expect(retry).resolves.toEqual({ signedIn: false });
	});

	it("does not authorize from a stale reconcile read when a newer refresh reported pending", async () => {
		const account = new FakeKiloAccount();
		const { kernel } = await boot({ account });
		await vi.waitFor(() => expect(accountOf(kernel).getState().signedIn).toBe(false));

		const first = accountOf(kernel).methods.signIn(undefined);
		await vi.waitFor(() =>
			expect(accountOf(kernel).getState().deviceSignIn.status).toBe("waiting"),
		);
		account.deny("socket hang up");
		await expect(first).resolves.toEqual({ signedIn: false });

		const defaultRead = account.authStatus.bind(account);
		let releaseReconcileRead!: () => void;
		let readCount = 0;
		account.authStatus = async () => {
			readCount += 1;
			if (readCount === 1) {
				await new Promise<void>((resolve) => (releaseReconcileRead = resolve));
			}
			return defaultRead();
		};

		const retry = accountOf(kernel).methods.signIn(undefined);
		await vi.waitFor(() => expect(readCount).toBe(1));
		// First refresh proves signed_out, then a later refresh reports pending.
		await accountOf(kernel).methods.refresh(undefined);
		account.managed = { state: "pending" };
		await accountOf(kernel).methods.refresh(undefined);
		releaseReconcileRead();

		await expect(retry).resolves.toEqual({ signedIn: false });
		expect(account.authorizeOptions).toHaveLength(1);

		// Pressing Try again while still pending must still reconcile instead of authorizing.
		await expect(accountOf(kernel).methods.signIn(undefined)).resolves.toEqual({
			signedIn: false,
		});
		expect(account.authorizeOptions).toHaveLength(1);
	});

	it("refuses confirmSignIn once a refresh observes an enrollment block", async () => {
		const account = new FakeKiloAccount();
		account.legacyAccount = true;
		account.projection = {
			displayName: "Ada Lovelace",
			account: { email: "ada@example.com", name: "Ada Lovelace" },
			confirmationRequired: true,
		};
		const { kernel } = await boot({ account });
		await vi.waitFor(() => expect(accountOf(kernel).getState().legacyAccount).toBe(true));

		const signingIn = accountOf(kernel).methods.reconnect(undefined);
		await vi.waitFor(() =>
			expect(accountOf(kernel).getState().deviceSignIn.status).toBe("waiting"),
		);
		account.approve();
		await vi.waitFor(() =>
			expect(accountOf(kernel).getState().deviceSignIn.status).toBe("confirming"),
		);

		account.managed = { state: "failed", reason: "revocation_pending" };
		await accountOf(kernel).methods.refresh(undefined);
		await accountOf(kernel).methods.confirmSignIn({ attemptID: "attempt-1" });
		expect(account.confirmed).toEqual([]);

		await accountOf(kernel).methods.cancelSignIn(undefined);
		await expect(signingIn).resolves.toEqual({ signedIn: false });
	});

	it("does not attribute an in-app login when another client swaps accounts during reconnect finish", async () => {
		const account = new FakeKiloAccount();
		account.legacyAccount = true;
		account.projection = {
			displayName: "Ada Lovelace",
			account: { email: "ada@example.com", name: "Ada Lovelace" },
			confirmationRequired: true,
		};
		const { kernel, tracked } = await boot({ account });
		await vi.waitFor(() => expect(accountOf(kernel).getState().legacyAccount).toBe(true));

		const signingIn = accountOf(kernel).methods.reconnect(undefined);
		await vi.waitFor(() =>
			expect(accountOf(kernel).getState().deviceSignIn.status).toBe("waiting"),
		);
		account.approve();
		await vi.waitFor(() =>
			expect(accountOf(kernel).getState().deviceSignIn.status).toBe("confirming"),
		);
		// Another client replaces the shared credential store before the finishing read.
		account.profileResult = {
			...PROFILE,
			profile: { ...PROFILE.profile, email: "other@example.com" },
		};
		await accountOf(kernel).methods.confirmSignIn({ attemptID: "attempt-1" });

		await expect(signingIn).resolves.toEqual({ signedIn: false });
		expect(accountOf(kernel).getState().profile?.profile.email).toBe("other@example.com");
		expect(events(tracked)).not.toContain("kilo.core/logged-in");
	});
	it("keeps the attempt cancellable when authorize returns a valid id with an invalid verification url", async () => {
		const account = new FakeKiloAccount();
		account.authorize = async () => {
			throw new ManagedInvalidAuthorizeResponse("attempt-bad-url");
		};
		const { kernel } = await boot({ account });
		await vi.waitFor(() => expect(accountOf(kernel).getState().signedIn).toBe(false));

		await expect(accountOf(kernel).methods.signIn(undefined)).resolves.toEqual({
			signedIn: false,
		});
		expect(accountOf(kernel).getState().deviceSignIn).toMatchObject({
			status: "error",
			attemptID: "attempt-bad-url",
		});

		await accountOf(kernel).methods.cancelSignIn(undefined);
		await vi.waitFor(() => expect(account.cancelled).toEqual(["attempt-bad-url"]));
	});

	it("shares an in-flight late-authorize cancel with a sign-in retry instead of sending two deletes", async () => {
		const account = new FakeKiloAccount();
		let releaseAuthorize!: (value: {
			url: string;
			instructions: string;
			attemptID: string;
		}) => void;
		const defaultAuthorize = account.authorize.bind(account);
		account.authorize = () => new Promise((resolve) => (releaseAuthorize = resolve));
		let cancelCalls = 0;
		let releaseCancel!: () => void;
		account.cancel = async (attemptID) => {
			cancelCalls += 1;
			await new Promise<void>((resolve) => (releaseCancel = resolve));
			account.cancelled.push(attemptID);
		};
		const { kernel } = await boot({ account });
		await vi.waitFor(() => expect(accountOf(kernel).getState().signedIn).toBe(false));

		const first = accountOf(kernel).methods.signIn(undefined);
		await vi.waitFor(() =>
			expect(accountOf(kernel).getState().deviceSignIn.status).toBe("initiating"),
		);
		await accountOf(kernel).methods.cancelSignIn(undefined);
		releaseAuthorize({
			url: "https://app.kilo.ai/device",
			instructions: "code: ABCD-1234",
			attemptID: "attempt-late",
		});
		await expect(first).resolves.toEqual({ signedIn: false });
		await vi.waitFor(() => expect(cancelCalls).toBe(1));

		// Retry while the late cancel is still in flight; it must await the same cancel.
		account.authorize = defaultAuthorize;
		const second = accountOf(kernel).methods.signIn(undefined);
		releaseCancel();
		await vi.waitFor(() =>
			expect(accountOf(kernel).getState().deviceSignIn.status).toBe("waiting"),
		);
		expect(cancelCalls).toBe(1);
		expect(account.cancelled).toEqual(["attempt-late"]);
		await accountOf(kernel).methods.cancelSignIn(undefined);
		await expect(second).resolves.toEqual({ signedIn: false });
	});

	it("keeps the sign-out retry notice when sign-out fails generically while still signed in and across signed-in refreshes", async () => {
		const account = new FakeKiloAccount();
		account.authenticated = true;
		account.signOutError = new Error("network reset");
		const { kernel, tracked } = await boot({ account });
		await vi.waitFor(() => expect(accountOf(kernel).getState().signedIn).toBe(true));

		await accountOf(kernel).methods.signOut(undefined);

		expect(accountOf(kernel).getState()).toMatchObject({
			signedIn: true,
			signOutError: "Sign-out didn’t finish; retry",
		});
		expect(kernel.kernelSdk.context.get(SIGNED_IN_KEY)).toBe(false);
		expect(events(tracked)).not.toContain("kilo.core/logged-out");

		// A later refresh still reporting signed_in must not erase the retry fence.
		await accountOf(kernel).methods.refresh(undefined);
		expect(accountOf(kernel).getState().signOutError).toBe("Sign-out didn’t finish; retry");
	});

	it("keeps an inactive grant blocked across an indeterminate pending refresh", async () => {
		const account = new FakeKiloAccount();
		account.managed = { state: "failed", reason: "inactive" };
		const { kernel } = await boot({ account });
		await vi.waitFor(() => expect(accountOf(kernel).getState().signInExpired).toBe(true));

		account.managed = { state: "pending" };
		await accountOf(kernel).methods.refresh(undefined);

		expect(accountOf(kernel).getState().signInExpired).toBe(true);
		await expect(accountOf(kernel).methods.signIn(undefined)).resolves.toEqual({
			signedIn: false,
		});
		expect(account.authorizeOptions).toEqual([]);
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
		const { kernel, setServerStatus } = await boot();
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
		expect(accountOf(kernel).getState().deviceSignIn).toMatchObject({
			status: "error",
			error: "The code expired.",
			// An unclassified failure keeps the attempt available to Cancel.
			attemptID: "attempt-1",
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
							managed: { state: "failed", reason: "revocation_pending" },
							legacyAccount: false,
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
			managed: { state: "failed", reason: "unavailable" },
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
						resolve({
							managed: { state: "signed_in", displayName: "Ada Lovelace" },
							legacyAccount: false,
						})),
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

	it("adopts kilo.account's acceptance without reporting a new acceptance", async () => {
		const account = { version: KILO_TERMS_VERSION, acceptedAt: 42, linkedAccounts: ["old"] };
		const { kernel, tracked, storage } = await boot({
			predecessorTerms: [() => JSON.stringify(account)],
		});

		expect(termsOf(kernel).getState()).toEqual({
			version: KILO_TERMS_VERSION,
			accepted: true,
			acceptedAt: 42,
		});
		expect(termsKv(storage).snapshot()).toEqual({ ...account, adoptedPredecessors: true });
		expect(kernel.kernelSdk.context.get(TERMS_ACCEPTED_KEY)).toBe(true);
		await termsOf(kernel).methods.accept({ version: KILO_TERMS_VERSION });
		expect(events(tracked)).not.toContain("kilo.core/terms-accepted");

		const later = { version: KILO_TERMS_VERSION, acceptedAt: 99, linkedAccounts: [] };
		const second = await boot({ storage, predecessorTerms: [() => JSON.stringify(later)] });
		expect(termsOf(second.kernel).getState().acceptedAt).toBe(42);
	});

	it("keeps an acceptance made here over kilo.account's", async () => {
		const storage = createMemoryStorage();
		termsKv(storage).set({ version: KILO_TERMS_VERSION, acceptedAt: 1, linkedAccounts: [] });
		const earlier = { version: KILO_TERMS_VERSION, acceptedAt: 42, linkedAccounts: [] };
		const { kernel } = await boot({ storage, predecessorTerms: [() => JSON.stringify(earlier)] });

		expect(termsOf(kernel).getState().acceptedAt).toBe(1);
	});

	it("tries the kilo.account acceptance again next launch when it can't be read", async () => {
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

	it("doesn't report an acceptance for an account it already linked", async () => {
		const storage = createMemoryStorage();
		const earlierKey = createHash("sha256").update("kilo-terms:ada@example.com").digest("hex");
		termsKv(storage).set({
			version: KILO_TERMS_VERSION,
			acceptedAt: 42,
			linkedAccounts: [earlierKey],
		});
		const account = new FakeKiloAccount();
		account.authenticated = true;
		const { kernel, tracked } = await boot({ account, storage });

		await vi.waitFor(() => expect(accountOf(kernel).getState().signedIn).toBe(true));
		await accountOf(kernel).methods.refresh(undefined);

		expect(termsOf(kernel).getState().accepted).toBe(true);
		expect(events(tracked)).not.toContain("kilo.core/terms-linked");
	});

	it("handles KiloServer already in error state when activateAccount runs", async () => {
		const { kernel } = await boot({
			serverFirst: true,
			server: { status: "error", message: "failed to boot" },
		});

		expect(accountOf(kernel).getState().connection).toBe("unavailable");
	});
});

describe("managed organization authorization and switching", () => {
	const KILO_ORG = { id: "9d278969-5453-4ae3-a51f-a8d2274a7b56", name: "Kilo", role: "member" };
	const PERSONAL_DISABLED_UNSELECTED: KiloProfile = {
		profile: {
			email: "gjennings@kilocode.ai",
			name: "Greg Jennings",
			organizations: [KILO_ORG],
			hasPersonalAccount: false,
		},
		balance: null,
		kiloPass: null,
		currentOrgId: null,
		policyOrganization: true,
		accountVersion: "v-unselected",
		clientContext: {
			status: "available",
			organizations: [{ id: KILO_ORG.id, managed: true }],
			hasPersonalAccount: false,
			lockedOrganizationId: null,
		},
	};
	const PERSONAL_DISABLED_AUTHORIZED: KiloProfile = {
		...PERSONAL_DISABLED_UNSELECTED,
		balance: { balance: 450 },
		balanceScope: "organization",
		currentOrgId: KILO_ORG.id,
		accountVersion: "v-authorized",
	};

	it("auto-starts required SSO org authorization right after sign-in when personal access is disabled", async () => {
		const account = new FakeKiloAccount();
		account.profileResult = PERSONAL_DISABLED_UNSELECTED;
		account.orgStartResult = {
			status: "pending",
			kind: "device",
			attemptID: "org-sso-1",
			url: "https://uts.kiloapps.io/device#user_code=KILO-1234",
			code: "KILO-1234",
			expiresAt: Date.now() + 300_000,
		};
		const { kernel, opened, focusMain } = await boot({ account });
		await vi.waitFor(() => expect(accountOf(kernel).getState().signedIn).toBe(false));

		const signingIn = accountOf(kernel).methods.signIn(undefined);
		await vi.waitFor(() =>
			expect(accountOf(kernel).getState().deviceSignIn.status).toBe("waiting"),
		);
		account.approve();
		await signingIn;

		await vi.waitFor(() =>
			expect(accountOf(kernel).getState().organizationSwitch).toMatchObject({
				status: "waiting",
				kind: "device",
				organizationId: KILO_ORG.id,
				organizationName: "Kilo",
				attemptID: "org-sso-1",
				code: "KILO-1234",
			}),
		);
		expect(account.orgStartCalls).toEqual([KILO_ORG.id]);
		expect(opened).toContain("https://uts.kiloapps.io/device#user_code=KILO-1234");

		account.profileResult = PERSONAL_DISABLED_AUTHORIZED;
		account.approveOrganization();
		await vi.waitFor(() => {
			expect(accountOf(kernel).getState().organizationSwitch.status).toBe("idle");
			expect(accountOf(kernel).getState().profile?.currentOrgId).toBe(KILO_ORG.id);
		});
		expect(account.disposed).toHaveBeenCalledTimes(2);
		expect(focusMain).toHaveBeenCalledTimes(2);
	});

	it("completes an instant non-SSO org switch without opening a browser", async () => {
		const account = new FakeKiloAccount();
		account.authenticated = true;
		account.profileResult = PROFILE;
		account.orgStartResult = { status: "completed" };
		const { kernel, opened } = await boot({ account });
		await vi.waitFor(() => expect(accountOf(kernel).getState().profile?.currentOrgId).toBeNull());

		account.profileResult = { ...PROFILE, currentOrgId: "org-1", accountVersion: "v-org1" };
		const result = await accountOf(kernel).methods.selectOrganization({ organizationId: "org-1" });
		expect(result).toEqual({ switched: true });
		expect(accountOf(kernel).getState().profile?.currentOrgId).toBe("org-1");
		expect(accountOf(kernel).getState().organizationSwitch.status).toBe("idle");
		expect(opened).toEqual([]);
	});

	it("cancels a waiting SSO org switch on user cancel or sign-out", async () => {
		const account = new FakeKiloAccount();
		account.authenticated = true;
		account.profileResult = PERSONAL_DISABLED_UNSELECTED;
		account.orgStartResult = {
			status: "pending",
			kind: "device",
			attemptID: "org-cancel-1",
			url: "https://uts.kiloapps.io/device#user_code=ABCD-EFGH",
			code: "ABCD-EFGH",
			expiresAt: Date.now() + 300_000,
		};
		const { kernel } = await boot({ account });
		await vi.waitFor(() => expect(accountOf(kernel).getState().signedIn).toBe(true));

		const pending = accountOf(kernel).methods.selectOrganization({ organizationId: KILO_ORG.id });
		await vi.waitFor(() =>
			expect(accountOf(kernel).getState().organizationSwitch.status).toBe("waiting"),
		);
		await accountOf(kernel).methods.cancelOrganizationSwitch(undefined);
		await expect(pending).resolves.toEqual({ switched: false });
		expect(account.orgCancelCalls).toEqual(["org-cancel-1"]);
		expect(accountOf(kernel).getState().organizationSwitch.status).toBe("idle");

		// Sign-out also cancels an active org switch.
		const pending2 = accountOf(kernel).methods.selectOrganization({ organizationId: KILO_ORG.id });
		await vi.waitFor(() =>
			expect(accountOf(kernel).getState().organizationSwitch.status).toBe("waiting"),
		);
		await accountOf(kernel).methods.signOut(undefined);
		await expect(pending2).resolves.toEqual({ switched: false });
		expect(account.orgCancelCalls).toEqual(["org-cancel-1", "org-cancel-1"]);
	});

	it("reconciles a dropped completion reply when the CLI already committed the organization", async () => {
		const account = new FakeKiloAccount();
		account.authenticated = true;
		account.profileResult = PERSONAL_DISABLED_UNSELECTED;
		account.orgStartResult = {
			status: "pending",
			kind: "device",
			attemptID: "org-lost-1",
			url: "https://uts.kiloapps.io/device#user_code=LOST-1234",
			code: "LOST-1234",
			expiresAt: Date.now() + 300_000,
		};
		const { kernel } = await boot({ account });
		await vi.waitFor(() => expect(accountOf(kernel).getState().signedIn).toBe(true));

		const switching = accountOf(kernel).methods.selectOrganization({ organizationId: KILO_ORG.id });
		await vi.waitFor(() =>
			expect(accountOf(kernel).getState().organizationSwitch.status).toBe("waiting"),
		);
		account.profileResult = PERSONAL_DISABLED_AUTHORIZED;
		account.failOrganization(new Error("socket hang up"));
		await expect(switching).resolves.toEqual({ switched: true });
		expect(accountOf(kernel).getState().organizationSwitch.status).toBe("idle");
		expect(accountOf(kernel).getState().profile?.currentOrgId).toBe(KILO_ORG.id);
	});

	it("surfaces non-retryable organization errors and clears them on dismiss", async () => {
		const account = new FakeKiloAccount();
		account.authenticated = true;
		account.profileResult = PROFILE;
		account.orgStartResult = new ManagedOrganizationError(
			"organization_locked",
			"This account is restricted to its required organization.",
		);
		const { kernel } = await boot({ account });
		await vi.waitFor(() => expect(accountOf(kernel).getState().signedIn).toBe(true));

		await expect(
			accountOf(kernel).methods.selectOrganization({ organizationId: "org-1" }),
		).resolves.toEqual({ switched: false });
		expect(accountOf(kernel).getState().organizationSwitch).toMatchObject({
			status: "error",
			retryable: false,
			error: "This account is restricted to its required organization.",
		});

		await accountOf(kernel).methods.dismissOrganizationError(undefined);
		expect(accountOf(kernel).getState().organizationSwitch.status).toBe("idle");
	});

	it("abandons and cancels an in-flight organization switch when sign-in expires", async () => {
		let resolveLateComplete!: () => void;
		const account = new FakeKiloAccount();
		account.authenticated = true;
		account.profileResult = PERSONAL_DISABLED_UNSELECTED;
		account.orgStartResult = {
			status: "pending",
			kind: "device",
			attemptID: "org-expire-1",
			url: "https://uts.kiloapps.io/device#user_code=EXPR-1234",
			code: "EXPR-1234",
			expiresAt: Date.now() + 300_000,
		};
		// Keep completeOrganization pending past abort so resolving it exercises the late-approval guard.
		account.completeOrganization = () =>
			new Promise<void>((resolve) => {
				resolveLateComplete = resolve;
			});
		const { kernel, endTurn } = await boot({ account });
		await vi.waitFor(() => expect(accountOf(kernel).getState().signedIn).toBe(true));

		const switching = accountOf(kernel).methods.selectOrganization({ organizationId: KILO_ORG.id });
		await vi.waitFor(() =>
			expect(accountOf(kernel).getState().organizationSwitch.status).toBe("waiting"),
		);

		endTurn({
			name: "APIError",
			message: "Unauthorized",
			status: 401,
			code: "INVALID_TOKEN",
			url: KILO_GATEWAY_URL,
		});
		expect(account.orgCancelCalls).toEqual(["org-expire-1"]);
		expect(accountOf(kernel).getState().signInExpired).toBe(true);
		expect(accountOf(kernel).getState().organizationSwitch.status).toBe("idle");

		// A late approval from the abandoned flow must resolve switched:false without overwriting signInExpired.
		account.profileResult = PERSONAL_DISABLED_AUTHORIZED;
		resolveLateComplete();
		await expect(switching).resolves.toEqual({ switched: false });
		expect(account.disposed).not.toHaveBeenCalled();
		expect(accountOf(kernel).getState().signInExpired).toBe(true);
		expect(accountOf(kernel).getState().signedIn).toBe(false);
	});

	it("cancels the held org attempt when completeOrganization fails with 401", async () => {
		const account = new FakeKiloAccount();
		account.authenticated = true;
		account.profileResult = PERSONAL_DISABLED_UNSELECTED;
		account.orgStartResult = {
			status: "pending",
			kind: "device",
			attemptID: "org-401-complete",
			url: "https://uts.kiloapps.io/device#user_code=AUTH-4010",
			code: "AUTH-4010",
			expiresAt: Date.now() + 300_000,
		};
		const { kernel } = await boot({ account });
		await vi.waitFor(() => expect(accountOf(kernel).getState().signedIn).toBe(true));

		const switching = accountOf(kernel).methods.selectOrganization({ organizationId: KILO_ORG.id });
		await vi.waitFor(() =>
			expect(accountOf(kernel).getState().organizationSwitch.status).toBe("waiting"),
		);

		account.failOrganization(new KiloUnauthorizedError("inactive"));
		await expect(switching).resolves.toEqual({ switched: false });
		expect(account.orgCancelCalls).toEqual(["org-401-complete"]);
		expect(accountOf(kernel).getState().signInExpired).toBe(true);
	});

	it("reconciles profile state after cancelling an organization switch even if cancel is called twice", async () => {
		let releaseCancel!: () => void;
		const account = new FakeKiloAccount();
		account.authenticated = true;
		account.profileResult = PERSONAL_DISABLED_UNSELECTED;
		account.orgStartResult = {
			status: "pending",
			kind: "device",
			attemptID: "org-race-cancel",
			url: "https://uts.kiloapps.io/device#user_code=RACE-1111",
			code: "RACE-1111",
			expiresAt: Date.now() + 300_000,
		};
		const origCancel = account.cancelOrganization.bind(account);
		account.cancelOrganization = async (attemptID) => {
			await new Promise<void>((resolve) => {
				releaseCancel = resolve;
			});
			return origCancel(attemptID);
		};
		const { kernel } = await boot({ account });
		await vi.waitFor(() => expect(accountOf(kernel).getState().signedIn).toBe(true));

		const switching = accountOf(kernel).methods.selectOrganization({ organizationId: KILO_ORG.id });
		await vi.waitFor(() =>
			expect(accountOf(kernel).getState().organizationSwitch.status).toBe("waiting"),
		);

		// CLI already committed the org just before Desktop's Cancel arrives; a redundant Cancel must not drop reconciliation.
		account.profileResult = PERSONAL_DISABLED_AUTHORIZED;
		await accountOf(kernel).methods.cancelOrganizationSwitch(undefined);
		await accountOf(kernel).methods.cancelOrganizationSwitch(undefined);
		releaseCancel();
		await expect(switching).resolves.toEqual({ switched: false });
		await vi.waitFor(() =>
			expect(accountOf(kernel).getState().profile?.currentOrgId).toBe(KILO_ORG.id),
		);
	});

	it("retains attemptID during reconcile reads so concurrent cancel still cancels the server attempt", async () => {
		let releaseProfile!: () => void;
		const account = new FakeKiloAccount();
		account.authenticated = true;
		account.profileResult = PERSONAL_DISABLED_UNSELECTED;
		account.orgStartResult = {
			status: "pending",
			kind: "device",
			attemptID: "org-reconcile-cancel",
			url: "https://uts.kiloapps.io/device#user_code=RECN-1234",
			code: "RECN-1234",
			expiresAt: Date.now() + 300_000,
		};
		const { kernel } = await boot({ account });
		await vi.waitFor(() => expect(accountOf(kernel).getState().signedIn).toBe(true));

		const switching = accountOf(kernel).methods.selectOrganization({ organizationId: KILO_ORG.id });
		await vi.waitFor(() =>
			expect(accountOf(kernel).getState().organizationSwitch.status).toBe("waiting"),
		);

		// Hold the reconcile profile read open while the user clicks Cancel.
		const origProfile = account.profile.bind(account);
		let held = false;
		account.profile = async () => {
			if (!held) {
				held = true;
				await new Promise<void>((resolve) => {
					releaseProfile = resolve;
				});
			}
			return origProfile();
		};
		account.failOrganization(new Error("connection reset"));
		await vi.waitFor(() => expect(held).toBe(true));

		await accountOf(kernel).methods.cancelOrganizationSwitch(undefined);
		expect(account.orgCancelCalls).toEqual(["org-reconcile-cancel"]);
		releaseProfile();
		await expect(switching).resolves.toEqual({ switched: false });
	});

	it("does not report a false failure when refresh runs concurrently with org switch finishing", async () => {
		const account = new FakeKiloAccount();
		account.authenticated = true;
		account.profileResult = PROFILE;
		account.orgStartResult = { status: "completed" };
		const { kernel } = await boot({ account });
		await vi.waitFor(() => expect(accountOf(kernel).getState().signedIn).toBe(true));

		const origProfile = account.profile.bind(account);
		let firstFinishRead = true;
		account.profile = async () => {
			if (firstFinishRead) {
				firstFinishRead = false;
				// Trigger an overlapping refresh while the finishing read is in flight and await it.
				await accountOf(kernel).methods.refresh(undefined);
			}
			return origProfile();
		};
		account.profileResult = { ...PROFILE, currentOrgId: "org-1" };

		await expect(
			accountOf(kernel).methods.selectOrganization({ organizationId: "org-1" }),
		).resolves.toEqual({ switched: true });
		expect(accountOf(kernel).getState().organizationSwitch.status).toBe("idle");
		expect(accountOf(kernel).getState().profile?.currentOrgId).toBe("org-1");
	});

	it("cancels invalid start replies and uses organization-specific error copy", async () => {
		const account = new FakeKiloAccount();
		account.authenticated = true;
		account.profileResult = PROFILE;
		account.orgStartResult = new ManagedInvalidOrganizationStartResponse("org-bad-parse");
		const { kernel } = await boot({ account });
		await vi.waitFor(() => expect(accountOf(kernel).getState().signedIn).toBe(true));

		await expect(
			accountOf(kernel).methods.selectOrganization({ organizationId: "org-1" }),
		).resolves.toEqual({ switched: false });
		expect(account.orgCancelCalls).toEqual(["org-bad-parse"]);

		account.orgStartResult = new ManagedRateLimited(30);
		await accountOf(kernel).methods.selectOrganization({ organizationId: "org-1" });
		expect(accountOf(kernel).getState().organizationSwitch).toMatchObject({
			status: "error",
			error: "Too many organization authorization attempts. Try again in 30 seconds.",
		});

		account.orgStartResult = new ManagedAttemptEnded("denied");
		await accountOf(kernel).methods.selectOrganization({ organizationId: "org-1" });
		expect(accountOf(kernel).getState().organizationSwitch).toMatchObject({
			status: "error",
			error: "Organization authorization was denied in your browser.",
		});

		account.orgStartResult = new ManagedAccountMismatch();
		await accountOf(kernel).methods.selectOrganization({ organizationId: "org-1" });
		expect(accountOf(kernel).getState().organizationSwitch).toMatchObject({
			status: "error",
			error:
				"The browser approved organization authorization for a different Kilo account. Sign in to the matching account and try again.",
		});
	});

	it("defers single required-org auto-start until a post-sign-in profile refresh succeeds", async () => {
		const account = new FakeKiloAccount();
		account.profileResult = new Error("transient profile outage");
		account.orgStartResult = {
			status: "pending",
			kind: "device",
			attemptID: "org-deferred-1",
			url: "https://uts.kiloapps.io/device#user_code=DEFR-5678",
			code: "DEFR-5678",
			expiresAt: Date.now() + 300_000,
		};
		const { kernel } = await boot({ account });
		await vi.waitFor(() => expect(accountOf(kernel).getState().signedIn).toBe(false));

		const signingIn = accountOf(kernel).methods.signIn(undefined);
		await vi.waitFor(() =>
			expect(accountOf(kernel).getState().deviceSignIn.status).toBe("waiting"),
		);
		account.approve();
		await expect(signingIn).resolves.toEqual({ signedIn: true });
		expect(accountOf(kernel).getState().profile).toBeNull();
		expect(account.orgStartCalls).toEqual([]);

		// Recovering the profile triggers the single required-org auto-start once.
		account.profileResult = PERSONAL_DISABLED_UNSELECTED;
		await accountOf(kernel).methods.refresh(undefined);
		await vi.waitFor(() =>
			expect(accountOf(kernel).getState().organizationSwitch).toMatchObject({
				status: "waiting",
				organizationId: KILO_ORG.id,
				code: "DEFR-5678",
			}),
		);
		expect(account.orgStartCalls).toEqual([KILO_ORG.id]);
	});
});

describe("inMemoryTerms", () => {
	it("keeps the terms without touching storage", () => {
		const terms = inMemoryTerms(TermsRecord.empty());

		terms.set({ version: KILO_TERMS_VERSION, acceptedAt: 1 });

		expect(terms.snapshot()).toMatchObject({ version: KILO_TERMS_VERSION, acceptedAt: 1 });
	});
});
