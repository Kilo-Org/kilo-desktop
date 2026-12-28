import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

import { expect, type ElectronApplication } from "@playwright/test";
import { logger } from "@anaconda/playwright-utils/custom-logger";

import {
	confirmedProjection,
	personalProfile,
	UTS_ATTEMPT_ID,
	UTS_DEVICE_URL,
} from "../testdata/uts-auth.js";
import { callDomainObject } from "./kernel-bridge.js";

/** The Kilo CLI managed auth routes this stub answers. */
export type UtsAuthRoute =
	| "authStatus"
	| "profile"
	| "authorize"
	| "callback"
	| "confirm"
	| "cancel"
	| "orgStart"
	| "orgComplete"
	| "orgCancel"
	| "signOut"
	| "dispose";

/** What a route answers: an HTTP status and JSON body, or a dropped reply. */
export interface UtsAuthReply {
	readonly status?: number;
	readonly body?: unknown;
	readonly headers?: Record<string, string>;
	/** End the connection without answering, as a reply the app never sees. */
	readonly drop?: boolean;
}

/** One request the app made to the managed auth wire. */
export interface RecordedAuthRequest {
	/** Arrival order across every route, so tests can assert sequencing. */
	readonly sequence: number;
	readonly method: string;
	readonly pathname: string;
	readonly search: string;
	readonly query: Readonly<Record<string, string>>;
	readonly authorization: string | undefined;
	readonly body: unknown;
	/** The app closed the connection before the stub answered. */
	aborted: boolean;
}

/** A held request a test answers once it has inspected the in-flight UI. */
export interface UtsAuthGate {
	readonly request: RecordedAuthRequest;
	/** Answers the held request; resolves once the answer reached the socket. */
	respond(status: number, body?: unknown, headers?: Record<string, string>): Promise<void>;
	/** Ends the connection without an answer, as a lost reply. */
	drop(): void;
	/** Resolves when the app aborts the held request instead of waiting. */
	waitForAbort(): Promise<void>;
}

/** A one-shot answer for the next request of a route. */
export type UtsAuthHandler = (request: RecordedAuthRequest) => UtsAuthReply;

/** The main-process globals the bridge installs, shared with readers outside this module. */
export const UTS_BRIDGE_KEYS = {
	openedUrls: "__kiloUtsOpenedUrls",
	copiedTexts: "__kiloUtsCopiedTexts",
	originalFetch: "__kiloUtsOriginalFetch",
	originalOpenExternal: "__kiloUtsOriginalOpenExternal",
	originalClipboardWriteText: "__kiloUtsOriginalClipboardWriteText",
	fetchInstalled: "__kiloUtsFetchInstalled",
	fetchOrigin: "__kiloUtsFetchOrigin",
	shellInstalled: "__kiloUtsShellInstalled",
} as const;

interface Deferred<T> {
	readonly promise: Promise<T>;
	resolve(value: T): void;
	reject(reason: unknown): void;
}

/** A promise settled once, later, by the request it belongs to. */
function deferred<T>(): Deferred<T> {
	const box: {
		resolve: (value: T) => void;
		reject: (reason: unknown) => void;
	} = { resolve: () => undefined, reject: () => undefined };
	const promise = new Promise<T>((resolve, reject) => {
		box.resolve = resolve;
		box.reject = reject;
	});
	return {
		promise,
		resolve: (value) => box.resolve(value),
		reject: (reason) => box.reject(reason),
	};
}

/** What the bridge keeps on the Electron main process's `globalThis`. */
interface UtsBridgeScope {
	__kiloUtsOpenedUrls?: string[];
	__kiloUtsCopiedTexts?: string[];
	__kiloUtsOriginalFetch?: typeof fetch;
	__kiloUtsOriginalOpenExternal?: unknown;
	__kiloUtsOriginalClipboardWriteText?: unknown;
	__kiloUtsFetchInstalled?: boolean;
	__kiloUtsFetchOrigin?: string;
	__kiloUtsShellInstalled?: boolean;
}

/** The managed auth paths the main-process bridge forwards, as the CLI names them. */
const MANAGED_AUTH_PATHS = [
	"/kilo/auth-status",
	"/kilo/profile",
	"/kilo/organization/start",
	"/kilo/organization/complete",
	"/kilo/organization",
	"/provider/kilo/oauth/authorize",
	"/provider/kilo/oauth/callback",
	"/provider/kilo/oauth/confirm",
	"/provider/kilo/oauth",
	"/auth/kilo",
	"/global/dispose",
];

/** The route a request belongs to, or undefined for a request the stub does not serve. */
function routeOf(method: string, pathname: string): UtsAuthRoute | undefined {
	if (method === "GET" && pathname === "/kilo/auth-status") return "authStatus";
	if (method === "GET" && pathname === "/kilo/profile") return "profile";
	if (method === "POST" && pathname === "/kilo/organization/start") return "orgStart";
	if (method === "POST" && pathname === "/kilo/organization/complete") return "orgComplete";
	if (method === "DELETE" && pathname === "/kilo/organization") return "orgCancel";
	if (method === "POST" && pathname === "/provider/kilo/oauth/authorize") return "authorize";
	if (method === "POST" && pathname === "/provider/kilo/oauth/callback") return "callback";
	if (method === "POST" && pathname === "/provider/kilo/oauth/confirm") return "confirm";
	if (method === "DELETE" && pathname === "/provider/kilo/oauth") return "cancel";
	// `client.auth.remove({ providerID: "kilo" })` is `DELETE /auth/{providerID}`.
	if (method === "DELETE" && pathname === "/auth/kilo") return "signOut";
	if (method === "POST" && pathname === "/global/dispose") return "dispose";
	return undefined;
}

function parseJson(text: string): unknown {
	if (text === "") return undefined;
	try {
		return JSON.parse(text) as unknown;
	} catch {
		return text;
	}
}

/** The answers every route gives until a test changes them. */
function defaultReplies(): Record<UtsAuthRoute, UtsAuthReply> {
	return {
		authStatus: {
			body: { authenticated: false, uts: { state: "signed_out" }, legacyAccount: false },
		},
		profile: { body: personalProfile },
		authorize: {
			body: { url: UTS_DEVICE_URL, attemptID: UTS_ATTEMPT_ID, expiresAt: Date.now() + 300_000 },
		},
		callback: { body: true },
		confirm: { body: confirmedProjection },
		cancel: { body: true },
		orgStart: { body: { status: "completed" } },
		orgComplete: { body: true },
		orgCancel: { body: true },
		signOut: { body: true },
		dispose: { body: true },
	};
}

/**
 * Local stand-in for the Kilo CLI's managed (UTS) account wire, plus the
 * Electron main-process bridge that routes the app's account requests to it.
 *
 * The packaged app reads its account from the bundled Kilo CLI over loopback.
 * This stub binds its own loopback port and, from the main process, forwards
 * only the managed auth routes there — `/global/health`, `/session`, `/event`
 * and every other route still reach the real CLI. `shell.openExternal` and
 * `clipboard.writeText` are recorded instead of reaching the OS, so a spec can
 * prove which device page opened and what the Copy buttons put on the
 * clipboard on Linux, macOS and Windows alike.
 *
 * State answers every request by default; `enqueue` answers one request, and
 * `gate` holds one open so a test can inspect the in-flight UI (initiating,
 * waiting, confirming) before answering or letting the app abort it.
 */
export class UtsAuthStub {
	private server: Server | undefined;
	private stubUrl = "";
	private app: ElectronApplication | undefined;
	private readonly recorded: RecordedAuthRequest[] = [];
	private readonly replies = defaultReplies();
	private readonly gates = new Map<UtsAuthRoute, Deferred<UtsAuthGate>>();
	private readonly handlers = new Map<UtsAuthRoute, UtsAuthHandler[]>();
	private readonly activeGates = new Set<{ drop(): void }>();
	private readonly openResponses = new Set<ServerResponse>();
	private sequence = 0;

	/** Starts the loopback server. The app is bridged separately, in `attach`. */
	static async start(): Promise<UtsAuthStub> {
		const stub = new UtsAuthStub();
		await stub.listen();
		return stub;
	}

	get url(): string {
		return this.stubUrl;
	}

	/** Routes the app's managed auth wire here and records OS hand-offs. Idempotent. */
	async attach(app?: ElectronApplication): Promise<void> {
		if (app) this.app = app;
		const attached = this.app;
		if (!attached) throw new Error("The UTS auth stub needs an app to attach to.");
		await attached.evaluate(
			async ({ shell, clipboard }, { stubUrl, paths }: { stubUrl: string; paths: string[] }) => {
				const scope = globalThis as unknown as UtsBridgeScope;
				const stubOrigin = new URL(stubUrl).origin;

				if (scope.__kiloUtsShellInstalled !== true) {
					scope.__kiloUtsOpenedUrls = [];
					scope.__kiloUtsCopiedTexts = [];
					scope.__kiloUtsOriginalOpenExternal ??= shell.openExternal;
					scope.__kiloUtsOriginalClipboardWriteText ??= clipboard.writeText;
					shell.openExternal = async (url: string) => {
						scope.__kiloUtsOpenedUrls?.push(url);
					};
					clipboard.writeText = async (text: string) => {
						scope.__kiloUtsCopiedTexts?.push(text);
					};
					scope.__kiloUtsShellInstalled = true;
				}

				if (scope.__kiloUtsFetchInstalled === true && scope.__kiloUtsFetchOrigin === stubOrigin) {
					return;
				}
				const originalFetch = scope.__kiloUtsOriginalFetch ?? globalThis.fetch;
				scope.__kiloUtsOriginalFetch = originalFetch;
				globalThis.fetch = async (
					input: string | URL | Request,
					init?: RequestInit,
				): Promise<Response> => {
					const target =
						typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
					let parsed: URL;
					try {
						parsed = new URL(target);
					} catch {
						return originalFetch(input, init);
					}
					const loopback = parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost";
					if (!loopback || parsed.origin === stubOrigin || !paths.includes(parsed.pathname)) {
						return originalFetch(input, init);
					}
					const forwarded = `${stubOrigin}${parsed.pathname}${parsed.search}`;
					if (!(input instanceof Request)) return originalFetch(forwarded, init);
					// The SDK v2 client sends one Request and no init; the account
					// client sends a string plus init. Rebuild the request so the body
					// is read here, once, instead of a locked stream.
					const method = (init?.method ?? input.method).toUpperCase();
					const headers = new Headers(input.headers);
					if (init?.headers !== undefined) {
						new Headers(init.headers).forEach((value, name) => headers.set(name, value));
					}
					const signal = init?.signal ?? input.signal;
					let body: RequestInit["body"];
					if (method !== "GET" && method !== "HEAD") {
						if (init?.body !== undefined && init.body !== null) body = init.body;
						else if (input.body !== null) body = await input.arrayBuffer();
					}
					return originalFetch(forwarded, {
						method,
						headers,
						...(body === undefined ? {} : { body }),
						signal,
					});
				};
				scope.__kiloUtsFetchInstalled = true;
				scope.__kiloUtsFetchOrigin = stubOrigin;
			},
			{ stubUrl: this.stubUrl, paths: MANAGED_AUTH_PATHS },
		);
	}

	/** Stops routing the app's account requests here; the recorded values stay. */
	async detach(): Promise<void> {
		const app = this.app;
		if (!app) return;
		await app
			.evaluate(({ shell, clipboard }, stubUrl: string) => {
				const scope = globalThis as unknown as UtsBridgeScope;
				const stubOrigin = new URL(stubUrl).origin;
				if (scope.__kiloUtsFetchOrigin !== undefined && scope.__kiloUtsFetchOrigin !== stubOrigin) {
					return;
				}
				if (scope.__kiloUtsOriginalFetch) globalThis.fetch = scope.__kiloUtsOriginalFetch;
				if (scope.__kiloUtsOriginalOpenExternal !== undefined) {
					shell.openExternal = scope.__kiloUtsOriginalOpenExternal as typeof shell.openExternal;
				}
				if (scope.__kiloUtsOriginalClipboardWriteText !== undefined) {
					clipboard.writeText =
						scope.__kiloUtsOriginalClipboardWriteText as typeof clipboard.writeText;
				}
				delete scope.__kiloUtsFetchInstalled;
				delete scope.__kiloUtsFetchOrigin;
				delete scope.__kiloUtsShellInstalled;
			}, this.stubUrl)
			.catch(() => undefined);
	}

	/** Drops held requests, forgets recorded ones, and restores the signed-out defaults. */
	async reset(): Promise<void> {
		this.recorded.length = 0;
		this.sequence = 0;
		this.handlers.clear();
		this.resetOpenWork("reset");
		const defaults = defaultReplies();
		for (const route of Object.keys(defaults) as UtsAuthRoute[]) {
			this.replies[route] = defaults[route];
		}
		await this.clearBridgeRecords();
	}

	/** Stops the server. Held requests are dropped so `close` never waits on them. */
	async close(): Promise<void> {
		await this.detach();
		this.resetOpenWork("close");
		const server = this.server;
		this.server = undefined;
		if (!server) return;
		server.closeAllConnections();
		await new Promise<void>((resolve) => {
			server.close(() => resolve());
		});
	}

	// — Stateful answers ————————————————————————————————————————————————

	/** The managed status `GET /kilo/auth-status` reports. */
	setAuthStatus(managed: unknown, legacyAccount = false): void {
		this.replies.authStatus = { body: { authenticated: false, uts: managed, legacyAccount } };
	}

	/** The account `GET /kilo/profile` returns once the CLI reports signed in. */
	setProfile(profile: unknown): void {
		this.replies.profile = { body: profile };
	}

	/** A profile read that fails, as an expired sign-in (401) or a passing failure (500). */
	setProfileError(status: number, body: unknown = { message: "profile unavailable" }): void {
		this.replies.profile = { status, body };
	}

	/** Replaces a route's default answer for every later request. */
	setReply(route: UtsAuthRoute, reply: UtsAuthReply): void {
		this.replies[route] = reply;
	}

	// — One-shot answers and held requests ——————————————————————————————

	/** Answers the next request of `route` with `handler`, then falls back to the default. */
	enqueue(route: UtsAuthRoute, handler: UtsAuthHandler): void {
		const queue = this.handlers.get(route) ?? [];
		queue.push(handler);
		this.handlers.set(route, queue);
	}

	/**
	 * Holds the next request of `route` open. Await the returned promise after
	 * the action that starts the request, then inspect the UI before answering
	 * with `respond` or letting the app abort with `waitForAbort`.
	 */
	gate(route: UtsAuthRoute): Promise<UtsAuthGate> {
		if (this.gates.has(route)) {
			throw new Error(`The UTS auth stub already holds a pending ${route} gate.`);
		}
		const pending = deferred<UtsAuthGate>();
		void pending.promise.catch(() => undefined);
		this.gates.set(route, pending);
		return pending.promise;
	}

	// — Account domain helpers ——————————————————————————————————————————

	/** Applies every setting above by re-reading the account through the app. */
	async refreshAccount(): Promise<void> {
		await callDomainObject({ domainId: "kilo.core/account", method: "refresh" });
	}

	/** Restarts the bundled Kilo CLI; the account re-reads once it is ready. */
	async restartKiloServer(): Promise<void> {
		await callDomainObject({ domainId: "kilo.core/server", method: "restart" });
	}

	/** Runs the account's own sign-in, as the Account panel's Sign in does. */
	async signInFromDomain(): Promise<{ signedIn: boolean }> {
		const result = await callDomainObject({ domainId: "kilo.core/account", method: "signIn" });
		if (
			typeof result !== "object" ||
			result === null ||
			!("signedIn" in result) ||
			typeof result.signedIn !== "boolean"
		) {
			throw new Error(
				`The account's signIn returned an unexpected result: ${JSON.stringify(result)}`,
			);
		}
		return { signedIn: result.signedIn };
	}

	/** Runs the account's own sign-out, as the panels' Sign out controls do. */
	async signOutFromDomain(): Promise<void> {
		await callDomainObject({ domainId: "kilo.core/account", method: "signOut" });
	}

	/** Ends any sign-in the app still holds, so the next test starts signed out. */
	async cancelSignIn(): Promise<void> {
		await callDomainObject({ domainId: "kilo.core/account", method: "cancelSignIn" }).catch(
			() => undefined,
		);
	}

	/** Ends any organization switch the app still holds, so the next test starts clean. */
	async cancelOrganizationSwitch(): Promise<void> {
		await callDomainObject({
			domainId: "kilo.core/account",
			method: "cancelOrganizationSwitch",
		}).catch(() => undefined);
	}

	// — Recorded requests ——————————————————————————————————————————————

	/** Every request the app made, oldest first. */
	requests(): readonly RecordedAuthRequest[] {
		return [...this.recorded];
	}

	/** The requests of one route, oldest first. */
	requestsFor(route: UtsAuthRoute): readonly RecordedAuthRequest[] {
		return this.recorded.filter((request) => routeOf(request.method, request.pathname) === route);
	}

	requestCount(route: UtsAuthRoute): number {
		return this.requestsFor(route).length;
	}

	lastRequest(route: UtsAuthRoute): RecordedAuthRequest | undefined {
		return this.requestsFor(route).at(-1);
	}

	/** Waits until the route has been requested `expected` times. */
	async verifyRequestCount(route: UtsAuthRoute, expected: number, message: string): Promise<void> {
		await expect.poll(() => this.requestCount(route), { message }).toBe(expected);
	}

	/** Waits until the route's request count is still the `baseline` the caller saw. */
	async verifyNoNewRequests(route: UtsAuthRoute, baseline: number, message: string): Promise<void> {
		await expect.poll(() => this.requestCount(route), { message }).toBe(baseline);
	}

	/** The last request of a route carried the exact JSON body the CLI contract names. */
	async verifyBody(route: UtsAuthRoute, expected: unknown, message: string): Promise<void> {
		await expect
			.poll(() => this.lastRequest(route)?.body ?? "<no request>", { message })
			.toEqual(expected);
	}

	/** One recorded (e.g. held) request carried the exact JSON body the CLI contract names. */
	async verifyRecordedBody(
		request: RecordedAuthRequest,
		expected: unknown,
		message: string,
	): Promise<void> {
		await expect(request.body, message).toEqual(expected);
	}

	/** The last request of a route named the attempt in its query string. */
	async verifyAttemptQuery(route: UtsAuthRoute, attemptID: string, message: string): Promise<void> {
		await expect
			.poll(() => this.lastRequest(route)?.query["attemptID"], { message })
			.toBe(attemptID);
	}

	/** The last request of a route carried a Basic authorization header. */
	async verifyBasicAuthorization(route: UtsAuthRoute, message: string): Promise<void> {
		await expect
			.poll(() => this.lastRequest(route)?.authorization?.startsWith("Basic ") ?? false, {
				message,
			})
			.toBe(true);
	}

	/** The last request of a route named the directory the CLI's instance is scoped to. */
	async verifyDirectoryQuery(route: UtsAuthRoute, message: string): Promise<void> {
		await expect
			.poll(() => (this.lastRequest(route)?.query["directory"] ?? "").length > 0, { message })
			.toBe(true);
	}

	/** The last requests of these routes arrived in the order named. */
	async verifyRequestOrder(routes: readonly UtsAuthRoute[], message: string): Promise<void> {
		await expect.poll(() => this.sequencesInOrder(routes), { message }).toBe(true);
	}

	/** Waits until the app aborted the route's last request (its connection closed early). */
	async verifyRequestAborted(route: UtsAuthRoute, message: string): Promise<void> {
		await expect.poll(() => this.lastRequest(route)?.aborted ?? false, { message }).toBe(true);
	}

	// — Main-process hand-offs ———————————————————————————————————————————

	/** Every URL the app handed to `shell.openExternal`, oldest first. */
	async openedExternalUrls(): Promise<readonly string[]> {
		return this.readBridgeList(UTS_BRIDGE_KEYS.openedUrls);
	}

	/** Every text the app put on the clipboard, oldest first. */
	async copiedTexts(): Promise<readonly string[]> {
		return this.readBridgeList(UTS_BRIDGE_KEYS.copiedTexts);
	}

	/** Forgets the recorded URLs, so a later step can assert its own hand-off alone. */
	async clearOpenedExternalUrls(): Promise<void> {
		await this.clearBridgeList(UTS_BRIDGE_KEYS.openedUrls);
	}

	/** Forgets the recorded clipboard writes. */
	async clearCopiedTexts(): Promise<void> {
		await this.clearBridgeList(UTS_BRIDGE_KEYS.copiedTexts);
	}

	/** A value the app was launched with, read from its main process. */
	async launchEnvValue(name: string): Promise<string | undefined> {
		const app = this.app;
		if (!app) throw new Error("The UTS auth stub is not attached to an app.");
		return app.evaluate((_electron, key) => process.env[key], name);
	}

	/** The app was launched with this exact env value, in this exact case. */
	async verifyLaunchEnvValue(name: string, expected: string, message: string): Promise<void> {
		expect(await this.launchEnvValue(name), message).toBe(expected);
	}

	/**
	 * A managed grant that only signing out recovers must make the account's own
	 * `signIn` a no-op: nothing to authorize, so nothing new reaches the wire.
	 */
	async verifySignInRefusedWithoutAuthorize(message: string): Promise<void> {
		const baseline = this.requestCount("authorize");
		const before = this.requestCount("authStatus");
		const result = await this.signInFromDomain();
		expect(result.signedIn, message).toBe(false);
		await this.verifyNoNewRequests("authorize", baseline, message);
		await this.verifyNoNewRequests("authStatus", before, message);
	}

	private sequencesInOrder(routes: readonly UtsAuthRoute[]): boolean {
		let previous = 0;
		for (const route of routes) {
			const sequence = this.lastRequest(route)?.sequence ?? 0;
			if (sequence <= previous) return false;
			previous = sequence;
		}
		return true;
	}

	private async readBridgeList(key: string): Promise<readonly string[]> {
		const app = this.app;
		if (!app) return [];
		return app
			.evaluate((_electron, name) => {
				const values = (globalThis as unknown as Record<string, unknown>)[name];
				return Array.isArray(values) ? (values as string[]) : [];
			}, key)
			.catch(() => []);
	}

	private async clearBridgeList(key: string): Promise<void> {
		const app = this.app;
		if (!app) return;
		await app
			.evaluate((_electron, name) => {
				const scope = globalThis as unknown as Record<string, unknown>;
				if (Array.isArray(scope[name])) scope[name] = [];
			}, key)
			.catch(() => undefined);
	}

	private async clearBridgeRecords(): Promise<void> {
		await this.clearOpenedExternalUrls();
		await this.clearCopiedTexts();
	}

	// — HTTP ————————————————————————————————————————————————————————————

	private async listen(): Promise<void> {
		const server = createServer((request, response) => {
			this.handle(request, response).catch((error: unknown) => {
				logger.warn(`UTS auth stub failed ${request.method} ${request.url}: ${String(error)}`);
				response.destroy();
			});
		});
		await new Promise<void>((resolve, reject) => {
			server.once("error", reject);
			server.listen(0, "127.0.0.1", () => {
				server.off("error", reject);
				resolve();
			});
		});
		const address = server.address() as AddressInfo;
		this.server = server;
		this.stubUrl = `http://127.0.0.1:${address.port}`;
		logger.info(`UTS auth stub listening at ${this.stubUrl}.`);
	}

	private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
		const chunks: Buffer[] = [];
		try {
			for await (const chunk of request) chunks.push(chunk as Buffer);
		} catch {
			return;
		}
		const url = new URL(request.url ?? "/", "http://stub");
		const record: RecordedAuthRequest = {
			sequence: (this.sequence += 1),
			method: request.method ?? "",
			pathname: url.pathname,
			search: url.search,
			query: Object.fromEntries(url.searchParams.entries()),
			authorization: request.headers.authorization,
			body: parseJson(Buffer.concat(chunks).toString("utf8")),
			aborted: false,
		};
		this.recorded.push(record);

		const aborted = deferred<void>();
		response.on("close", () => {
			if (response.writableEnded) return;
			record.aborted = true;
			aborted.resolve();
		});

		const route = routeOf(record.method, record.pathname);
		if (route === undefined) {
			await this.write(response, { status: 404, body: { message: "not found" } });
			return;
		}
		const written = deferred<void>();
		this.openResponses.add(response);
		try {
			const reply = await this.dispatch(route, record, aborted.promise, written.promise);
			await this.write(response, reply);
		} finally {
			written.resolve();
			this.openResponses.delete(response);
		}
	}

	private async dispatch(
		route: UtsAuthRoute,
		record: RecordedAuthRequest,
		aborted: Promise<void>,
		written: Promise<void>,
	): Promise<UtsAuthReply> {
		const pendingGate = this.gates.get(route);
		if (pendingGate) {
			this.gates.delete(route);
			const reply = deferred<UtsAuthReply>();
			void aborted.then(() => reply.resolve({ drop: true }));
			const gate = { drop: () => reply.resolve({ drop: true }) };
			this.activeGates.add(gate);
			try {
				pendingGate.resolve({
					request: record,
					respond: (status, body, headers) => {
						reply.resolve({
							status,
							...(body === undefined ? {} : { body }),
							...(headers === undefined ? {} : { headers }),
						});
						return written;
					},
					drop: gate.drop,
					waitForAbort: () => aborted,
				});
				return await reply.promise;
			} finally {
				this.activeGates.delete(gate);
			}
		}
		const handler = this.handlers.get(route)?.shift();
		if (handler) return handler(record);
		return this.replies[route];
	}

	private async write(response: ServerResponse, reply: UtsAuthReply): Promise<void> {
		if (response.destroyed || response.writableEnded) return;
		if (reply.drop === true) {
			response.destroy();
			return;
		}
		response.statusCode = reply.status ?? 200;
		response.setHeader("content-type", "application/json");
		for (const [name, value] of Object.entries(reply.headers ?? {})) {
			response.setHeader(name, value);
		}
		const payload = reply.body === undefined ? "" : JSON.stringify(reply.body);
		await new Promise<void>((resolve) => {
			response.end(payload, () => resolve());
			response.once("close", () => resolve());
		});
	}

	private resetOpenWork(reason: string): void {
		for (const [route, pending] of this.gates) {
			pending.reject(new Error(`The pending ${route} gate was cleared by ${reason}.`));
		}
		this.gates.clear();
		for (const gate of this.activeGates) gate.drop();
		this.activeGates.clear();
		for (const response of this.openResponses) response.destroy();
		this.openResponses.clear();
	}
}
