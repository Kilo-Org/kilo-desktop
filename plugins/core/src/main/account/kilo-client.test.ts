import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { afterEach, describe, expect, it } from "vitest";

import type { ServerConnection } from "../../contracts";
import { createKiloAccountClient } from "./kilo-client";
import { KiloUnauthorizedError } from "./account-service";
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

interface Failure {
	readonly status: number;
	readonly body: unknown;
	readonly headers?: Record<string, string>;
}

interface Failures {
	readonly authorize?: Failure;
	readonly signOut?: Failure;
	readonly confirm?: Failure;
	readonly cancel?: Failure;
	readonly orgStart?: Failure;
	readonly orgComplete?: Failure;
	readonly orgCancel?: Failure;
}

interface Seen {
	readonly method: string;
	readonly url: string;
	readonly authorization: string | undefined;
	readonly body: unknown;
}

/** Every loopback server a test started, so teardown closes all of them. */
const servers: Server[] = [];

function closeServer(server: Server): Promise<void> {
	server.closeAllConnections();
	return new Promise((resolve) => server.close(() => resolve()));
}

async function listen(
	seen: Seen[],
	authorizeBody: unknown,
	failures: Failures = {},
	authStatusBody: unknown = {},
	callbackBody: unknown = true,
	confirmBody: unknown = {},
	profileBody: unknown = undefined,
	orgStartBody: unknown = { status: "completed" },
	orgCompleteBody: unknown = true,
): Promise<ServerConnection> {
	const server = createServer(async (request: IncomingMessage, response) => {
		const chunks: Buffer[] = [];
		for await (const chunk of request) chunks.push(chunk as Buffer);
		const text = Buffer.concat(chunks).toString("utf8");
		seen.push({
			method: request.method ?? "",
			url: request.url ?? "",
			authorization: request.headers.authorization,
			body: text === "" ? undefined : JSON.parse(text),
		});
		response.setHeader("content-type", "application/json");
		const path = (request.url ?? "").split("?")[0] ?? "";
		const failure =
			path === "/provider/kilo/oauth/authorize"
				? failures.authorize
				: path === "/provider/kilo/oauth/confirm"
					? failures.confirm
					: path === "/provider/kilo/oauth" && request.method === "DELETE"
						? failures.cancel
						: path === "/kilo/organization/start"
							? failures.orgStart
							: path === "/kilo/organization/complete"
								? failures.orgComplete
								: path === "/kilo/organization" && request.method === "DELETE"
									? failures.orgCancel
									: path.startsWith("/auth/")
										? failures.signOut
										: undefined;
		if (failure) {
			response.statusCode = failure.status;
			for (const [key, value] of Object.entries(failure.headers ?? {}))
				response.setHeader(key, value);
			response.end(JSON.stringify(failure.body));
		} else if (path === "/provider/kilo/oauth/authorize")
			response.end(JSON.stringify(authorizeBody));
		else if (path === "/kilo/auth-status") response.end(JSON.stringify(authStatusBody));
		else if (path === "/kilo/profile" && profileBody !== undefined)
			response.end(JSON.stringify(profileBody));
		else if (path === "/kilo/organization/start") response.end(JSON.stringify(orgStartBody));
		else if (path === "/kilo/organization/complete") response.end(JSON.stringify(orgCompleteBody));
		else if (path === "/kilo/organization" && request.method === "DELETE") response.end("true");
		else if (path === "/provider/kilo/oauth/callback") response.end(JSON.stringify(callbackBody));
		else if (path === "/provider/kilo/oauth/confirm") response.end(JSON.stringify(confirmBody));
		else if (path === "/provider/kilo/oauth" && request.method === "DELETE") response.end("true");
		else if (path.startsWith("/auth/") && request.method === "DELETE") response.end("true");
		else {
			response.statusCode = 404;
			response.end(JSON.stringify({ message: "not found" }));
		}
	});
	servers.push(server);
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const address = server.address() as AddressInfo;
	return {
		baseUrl: `http://127.0.0.1:${address.port}`,
		username: "kilo",
		password: "server-password",
		version: "7.8.43",
		globalDirectory: "/home",
		gatewayOrigin: "https://api.kilo.ai",
	};
}

afterEach(async () => {
	await Promise.all(servers.splice(0).map(closeServer));
});

describe("the Kilo account client's managed attempt bridge", () => {
	it("rejects a sign-in the server starts without an attempt id", async () => {
		const seen: Seen[] = [];
		const client = createKiloAccountClient(
			await listen(seen, {
				url: "https://app.kilo.ai/device",
				method: "auto",
				instructions: "code: ABCD-1234",
			}),
		);

		await expect(client.authorize()).rejects.toThrow("did not start a managed sign-in");

		const other = createKiloAccountClient(
			await listen([], {
				url: "https://app.kilo.ai/device",
				method: "auto",
				instructions: "",
				attemptID: 7,
			}),
		);
		await expect(other.authorize()).rejects.toThrow("did not start a managed sign-in");
	});

	it("rejects empty or non-web verification urls while retaining the attempt id", async () => {
		for (const badUrl of ["", "   ", "not-a-url", "javascript:alert(1)"]) {
			const client = createKiloAccountClient(
				await listen([], {
					url: badUrl,
					method: "auto",
					instructions: "",
					attemptID: "attempt-bad-url",
				}),
			);
			const error = await client.authorize().catch((caught: unknown) => caught);
			expect(error).toBeInstanceOf(ManagedInvalidAuthorizeResponse);
			expect((error as ManagedInvalidAuthorizeResponse).attemptID).toBe("attempt-bad-url");
		}
	});

	it("reports a plain error instead of raw schema output when the profile is malformed", async () => {
		const client = createKiloAccountClient(
			await listen([], {}, {}, {}, true, {}, { broken: true }),
		);

		await expect(client.profile()).rejects.toThrow(/^Could not load your Kilo account$/);
	});

	it("requests loopback OAuth first and returns the attempt id the server sends", async () => {
		const seen: Seen[] = [];
		const client = createKiloAccountClient(
			await listen(seen, {
				url: "https://uts.kilo.ai/authorize?response_type=code&client_id=kilo-cli",
				method: "auto",
				instructions: "Open URL to sign in to your Kilo account.",
				attemptID: "attempt-1",
			}),
		);

		await expect(client.authorize()).resolves.toEqual({
			url: "https://uts.kilo.ai/authorize?response_type=code&client_id=kilo-cli",
			instructions: "Open URL to sign in to your Kilo account.",
			attemptID: "attempt-1",
		});
		const authorize = seen.find((entry) => entry.url.startsWith("/provider/kilo/oauth/authorize"));
		expect(authorize?.body).toEqual({ method: 0, flow: "loopback" });
	});

	it("falls back to device flow when the CLI loopback listener is unavailable", async () => {
		const seen: Seen[] = [];
		const server = createServer(async (request: IncomingMessage, response) => {
			const chunks: Buffer[] = [];
			for await (const chunk of request) chunks.push(chunk as Buffer);
			const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
				method: number;
				flow?: string;
				reconnect?: boolean;
			};
			seen.push({
				method: request.method ?? "",
				url: request.url ?? "",
				authorization: request.headers.authorization,
				body,
			});
			response.setHeader("content-type", "application/json");
			if (body.flow === "loopback") {
				response.statusCode = 400;
				response.end(JSON.stringify({ name: "BadRequest", data: { reason: "unavailable" } }));
				return;
			}
			response.end(
				JSON.stringify({
					url: "https://app.kilo.ai/device",
					method: "auto",
					instructions: "Open URL and enter code: ABCD-1234",
					attemptID: "attempt-fallback",
				}),
			);
		});
		servers.push(server);
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		const address = server.address() as AddressInfo;
		const client = createKiloAccountClient({
			baseUrl: `http://127.0.0.1:${address.port}`,
			username: "kilo",
			password: "server-password",
			version: "7.10.0",
			globalDirectory: "/home",
			gatewayOrigin: "https://api.kilo.ai",
		});

		await expect(client.authorize({ reconnect: true })).resolves.toEqual({
			url: "https://app.kilo.ai/device",
			instructions: "Open URL and enter code: ABCD-1234",
			attemptID: "attempt-fallback",
		});
		expect(seen.map((entry) => entry.body)).toEqual([
			{ method: 0, flow: "loopback", reconnect: true },
			{ method: 0, flow: "device", reconnect: true },
		]);
	});

	it("does not fall back to device flow on rate limits or active sign-in conflicts", async () => {
		const seen: Seen[] = [];
		const client = createKiloAccountClient(
			await listen(seen, {}, { authorize: { status: 429, body: { reason: "rate_limited" } } }),
		);

		await expect(client.authorize()).rejects.toBeInstanceOf(ManagedRateLimited);
		expect(seen).toHaveLength(1);
		expect(seen[0]?.body).toEqual({ method: 0, flow: "loopback" });
	});

	it("skips the device fallback when the caller cancels during a failing loopback authorize", async () => {
		const seen: Seen[] = [];
		const abort = new AbortController();
		const server = createServer(async (request: IncomingMessage, response) => {
			const chunks: Buffer[] = [];
			for await (const chunk of request) chunks.push(chunk as Buffer);
			const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
			seen.push({
				method: request.method ?? "",
				url: request.url ?? "",
				authorization: request.headers.authorization,
				body,
			});
			abort.abort();
			response.setHeader("content-type", "application/json");
			response.statusCode = 400;
			response.end(JSON.stringify({ name: "BadRequest", data: { reason: "unavailable" } }));
		});
		servers.push(server);
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		const address = server.address() as AddressInfo;
		const client = createKiloAccountClient({
			baseUrl: `http://127.0.0.1:${address.port}`,
			username: "kilo",
			password: "server-password",
			version: "7.10.0",
			globalDirectory: "/home",
			gatewayOrigin: "https://api.kilo.ai",
		});

		await expect(client.authorize(undefined, abort.signal)).rejects.toThrow(
			ACCOUNT_FAILURE_MESSAGES.unavailable,
		);
		expect(seen).toHaveLength(1);
		expect(seen[0]?.body).toEqual({ method: 0, flow: "loopback" });
	});

	it("surfaces structured HTTP 400 authorize reasons instead of bare HTTP status", async () => {
		for (const reason of [
			"store_prerequisite_absent",
			"store_inconsistent",
			"store_unavailable",
			"already_signed_in",
			"revocation_pending",
			"account_busy",
		] as const) {
			const client = createKiloAccountClient(
				await listen(
					[],
					{},
					{ authorize: { status: 400, body: { name: "BadRequest", data: { reason } } } },
				),
			);
			const failure = await client.authorize().catch((error: unknown) => error);
			expect(failure).toBeInstanceOf(ManagedAuthorizeFailed);
			expect((failure as ManagedAuthorizeFailed).reason).toBe(reason);
			expect((failure as ManagedAuthorizeFailed).message).toBe(ACCOUNT_FAILURE_MESSAGES[reason]);
		}

		const unknown = createKiloAccountClient(
			await listen(
				[],
				{},
				{
					authorize: { status: 400, body: { name: "BadRequest", data: { reason: "constructor" } } },
				},
			),
		);
		const unknownErr = await unknown.authorize().catch((error: unknown) => error);
		expect(unknownErr).toBeInstanceOf(ManagedAuthorizeFailed);
		expect((unknownErr as ManagedAuthorizeFailed).message).toBe(
			"Kilo did not start the sign-in (HTTP 400).",
		);

		const serverError = createKiloAccountClient(
			await listen([], {}, { authorize: { status: 500, body: { message: "boom" } } }),
		);
		const serverErr = await serverError.authorize().catch((error: unknown) => error);
		expect(serverErr).toBeInstanceOf(ManagedAuthorizeFailed);
		expect((serverErr as ManagedAuthorizeFailed).message).toBe(
			"Kilo did not start the sign-in (HTTP 500).",
		);
	});

	it("asks for the managed reconnect over loopback and uses the CLI's deadline", async () => {
		const seen: Seen[] = [];
		const expiresAt = Date.now() + 300_000;
		const client = createKiloAccountClient(
			await listen(seen, {
				url: "https://app.kilo.ai/device",
				method: "auto",
				instructions: "",
				attemptID: "attempt-r",
				expiresAt,
			}),
		);

		await expect(client.authorize({ reconnect: true })).resolves.toEqual({
			url: "https://app.kilo.ai/device",
			instructions: "",
			attemptID: "attempt-r",
			expiresAt,
		});
		const authorize = seen.find((entry) => entry.url.startsWith("/provider/kilo/oauth/authorize"));
		expect(authorize?.body).toEqual({ method: 0, flow: "loopback", reconnect: true });
	});

	it("returns the account a managed reconnect asks to confirm", async () => {
		const projection = {
			displayName: "Ada Lovelace",
			account: { email: "ada@example.com", name: "Ada Lovelace" },
			confirmationRequired: true,
		};
		const client = createKiloAccountClient(
			await listen(
				[],
				{ url: "https://app.kilo.ai/device", instructions: "", attemptID: "attempt-c" },
				{},
				{},
				projection,
			),
		);

		await expect(client.callback(new AbortController().signal, "attempt-c")).resolves.toEqual(
			projection,
		);
	});

	it("confirms the held attempt by id", async () => {
		const seen: Seen[] = [];
		const projection = {
			displayName: "Ada Lovelace",
			account: { email: "ada@example.com", name: null },
			confirmationRequired: false,
		};
		const client = createKiloAccountClient(await listen(seen, {}, {}, {}, true, projection));

		await expect(client.confirm("attempt-confirm")).resolves.toEqual(projection);
		const confirm = seen.find((entry) => entry.url.startsWith("/provider/kilo/oauth/confirm"));
		expect(confirm?.body).toEqual({ attemptID: "attempt-confirm" });
	});

	it("reports a terminal confirm refusal as an ended attempt", async () => {
		const client = createKiloAccountClient(
			await listen([], {}, { confirm: { status: 409, body: { error: "expired" } } }),
		);

		const failure = await client.confirm("attempt-expired").catch((error: unknown) => error);

		expect(failure).toBeInstanceOf(ManagedAttemptEnded);
		expect((failure as ManagedAttemptEnded).reason).toBe("expired");
	});

	it("echoes the attempt id in the callback body", async () => {
		const seen: Seen[] = [];
		const connection = await listen(seen, {
			url: "https://app.kilo.ai/device",
			method: "auto",
			instructions: "",
			attemptID: "attempt-2",
		});
		const client = createKiloAccountClient(connection);
		const { attemptID } = await client.authorize();
		await client.callback(new AbortController().signal, attemptID);

		const callbacks = seen.filter((entry) => entry.url.startsWith("/provider/kilo/oauth/callback"));
		expect(callbacks).toHaveLength(1);
		expect(callbacks[0]?.body).toEqual({ method: 0, attemptID: "attempt-2" });
		expect(callbacks[0]?.authorization?.startsWith("Basic ")).toBe(true);
	});

	it("refuses an unreadable callback body instead of calling it a result", async () => {
		const client = createKiloAccountClient(await listen([], {}, {}, {}, null));

		await expect(
			client.callback(new AbortController().signal, "attempt-truncated"),
		).rejects.toThrow("did not return a sign-in result");
	});

	it("cancels a managed attempt with DELETE and the attempt id", async () => {
		const seen: Seen[] = [];
		const client = createKiloAccountClient(await listen(seen, {}));

		await client.cancel("attempt-3");

		expect(seen).toContainEqual(
			expect.objectContaining({
				method: "DELETE",
				url: "/provider/kilo/oauth?attemptID=attempt-3",
				authorization: expect.stringMatching(/^Basic /),
			}),
		);
	});

	it("treats an unknown or already-gone cancel as done", async () => {
		const notFound = createKiloAccountClient(
			await listen([], {}, { cancel: { status: 404, body: { message: "not found" } } }),
		);
		await expect(notFound.cancel("gone-1")).resolves.toBeUndefined();

		const invalid = createKiloAccountClient(
			await listen([], {}, { cancel: { status: 409, body: { error: "invalid_request" } } }),
		);
		await expect(invalid.cancel("gone-2")).resolves.toBeUndefined();

		const transient = createKiloAccountClient(
			await listen([], {}, { cancel: { status: 500, body: { message: "boom" } } }),
		);
		await expect(transient.cancel("stuck")).rejects.toThrow();
	});

	it("reports a failed cancel instead of pretending the attempt ended", async () => {
		const seen: Seen[] = [];
		const connection = await listen(seen, {});
		const client = createKiloAccountClient({ ...connection, baseUrl: "http://127.0.0.1:1" });

		await expect(client.cancel("attempt-4")).rejects.toThrow();
	});

	it("turns a managed rate limit into a bounded retry interval", async () => {
		const seen: Seen[] = [];
		const client = createKiloAccountClient(
			await listen(
				seen,
				{},
				{ authorize: { status: 409, body: { error: "rate_limited", retryAfterSeconds: 10_000 } } },
			),
		);

		const failure = await client.authorize().catch((error: unknown) => error);

		expect(failure).toBeInstanceOf(ManagedRateLimited);
		expect((failure as ManagedRateLimited).retryAfterSeconds).toBe(600);
	});

	it("reads the managed retry interval from a Retry-After header", async () => {
		const seen: Seen[] = [];
		const client = createKiloAccountClient(
			await listen(
				seen,
				{},
				{
					authorize: {
						status: 429,
						body: { error: "rate_limited" },
						headers: { "retry-after": "42" },
					},
				},
			),
		);

		const failure = (await client
			.authorize()
			.catch((error: unknown) => error)) as ManagedRateLimited;

		expect(failure).toBeInstanceOf(ManagedRateLimited);
		expect(failure.retryAfterSeconds).toBe(42);
	});

	it("reads the main BadRequest envelope's rate limit", async () => {
		const seen: Seen[] = [];
		const client = createKiloAccountClient(
			await listen(
				seen,
				{},
				{
					authorize: {
						status: 429,
						body: { name: "BadRequest", data: { reason: "rate_limited", retryAfterSeconds: 42 } },
					},
				},
			),
		);

		const failure = (await client
			.authorize()
			.catch((error: unknown) => error)) as ManagedRateLimited;

		expect(failure).toBeInstanceOf(ManagedRateLimited);
		expect(failure.retryAfterSeconds).toBe(42);
	});

	it("leaves a plain rate limit as the generic failure", async () => {
		const seen: Seen[] = [];
		const client = createKiloAccountClient(
			await listen(seen, {}, { authorize: { status: 429, body: { message: "slow down" } } }),
		);

		await expect(client.authorize()).rejects.not.toBeInstanceOf(ManagedRateLimited);

		const other = createKiloAccountClient(
			await listen(
				seen,
				{},
				{
					authorize: { status: 429, body: { name: "BadRequest", data: { reason: "unavailable" } } },
				},
			),
		);
		await expect(other.authorize()).rejects.not.toBeInstanceOf(ManagedRateLimited);
	});

	it("reports a managed sign-out that did not finish", async () => {
		const seen: Seen[] = [];
		const client = createKiloAccountClient(
			await listen(seen, {}, { signOut: { status: 409, body: { error: "revocation_pending" } } }),
		);

		const failure = await client.signOut().catch((error: unknown) => error);

		expect(failure).toBeInstanceOf(ManagedSignOutFailed);
		expect((failure as ManagedSignOutFailed).reason).toBe("revocation_pending");
	});

	it("keeps a non-managed sign-out failure generic", async () => {
		const seen: Seen[] = [];
		const client = createKiloAccountClient(
			await listen(seen, {}, { signOut: { status: 500, body: { message: "server failed" } } }),
		);

		await expect(client.signOut()).rejects.not.toBeInstanceOf(ManagedSignOutFailed);
	});
});

describe("the Kilo account client's managed status", () => {
	it("reads the managed account status", async () => {
		const seen: Seen[] = [];
		const client = createKiloAccountClient(
			await listen(
				seen,
				{},
				{},
				{
					authenticated: true,
					type: "oauth",
					uts: { state: "signed_in", displayName: "Ada Lovelace" },
				},
			),
		);

		await expect(client.authStatus()).resolves.toEqual({
			managed: { state: "signed_in", displayName: "Ada Lovelace" },
			legacyAccount: false,
		});
	});

	it("reports the CLI's existing pre-UTS sign-in", async () => {
		const seen: Seen[] = [];
		const client = createKiloAccountClient(
			await listen(
				seen,
				{},
				{},
				{
					authenticated: false,
					uts: { state: "signed_out" },
					legacyAccount: true,
				},
			),
		);

		await expect(client.authStatus()).resolves.toEqual({
			managed: { state: "signed_out" },
			legacyAccount: true,
		});
	});

	it("refuses an auth status without a managed account state", async () => {
		const seen: Seen[] = [];
		const client = createKiloAccountClient(
			await listen(seen, {}, {}, { authenticated: true, type: "oauth" }),
		);

		await expect(client.authStatus()).rejects.toThrow();
	});

	it("accepts organization_access_blocked and browser_unavailable failure reasons", async () => {
		for (const reason of ["organization_access_blocked", "browser_unavailable"] as const) {
			const client = createKiloAccountClient(
				await listen([], {}, {}, { authenticated: false, uts: { state: "failed", reason } }),
			);
			await expect(client.authStatus()).resolves.toEqual({
				managed: { state: "failed", reason },
				legacyAccount: false,
			});
		}
	});
});

describe("the Kilo account client's policy-scoped profile and organization wire", () => {
	it("requests /kilo/profile with scope=policy and parses clientContext", async () => {
		const seen: Seen[] = [];
		const policyProfile = {
			profile: {
				email: "ada@kilocode.ai",
				name: "Ada Lovelace",
				organizations: [{ id: "org-kilo", name: "Kilo", role: "member" }],
				hasPersonalAccount: false,
			},
			balance: null,
			kiloPass: null,
			currentOrgId: null,
			policyOrganization: true,
			accountVersion: "v-1",
			clientContext: {
				status: "available",
				organizations: [{ id: "org-kilo", managed: true }],
				hasPersonalAccount: false,
				lockedOrganizationId: null,
			},
		};
		const client = createKiloAccountClient(await listen(seen, {}, {}, {}, true, {}, policyProfile));

		const result = await client.profile();
		expect(result.policyOrganization).toBe(true);
		expect(result.clientContext?.status).toBe("available");
		expect(seen[0]?.url).toBe("/kilo/profile?directory=%2Fhome&scope=policy");
	});

	it("starts, completes, and cancels policy-scoped organization switches", async () => {
		const seen: Seen[] = [];
		const client = createKiloAccountClient(
			await listen(
				seen,
				{},
				{},
				{},
				true,
				{},
				undefined,
				{
					status: "pending",
					attemptID: "org-att-1",
					kind: "device",
					url: "https://uts.kiloapps.io/device",
					completeUrl: "https://uts.kiloapps.io/device#user_code=BCDF-GHJK",
					code: "BCDF-GHJK",
					expiresAt: 1_900_000_000_000,
				},
				true,
			),
		);

		const started = await client.startOrganization("org-kilo", new AbortController().signal);
		expect(started).toEqual({
			status: "pending",
			kind: "device",
			attemptID: "org-att-1",
			url: "https://uts.kiloapps.io/device#user_code=BCDF-GHJK",
			code: "BCDF-GHJK",
			expiresAt: 1_900_000_000_000,
		});
		expect(seen[0]).toMatchObject({
			method: "POST",
			url: "/kilo/organization/start?directory=%2Fhome&scope=policy",
			body: { organizationId: "org-kilo", flow: "auto" },
		});

		await client.completeOrganization("org-att-1", new AbortController().signal);
		expect(seen[1]).toMatchObject({
			method: "POST",
			url: "/kilo/organization/complete?directory=%2Fhome&scope=policy",
			body: { attemptID: "org-att-1" },
		});

		await client.cancelOrganization("org-att-1");
		expect(seen[2]).toMatchObject({
			method: "DELETE",
			url: "/kilo/organization?directory=%2Fhome&scope=policy&attemptID=org-att-1",
		});
	});

	it("rejects non-web organization approval URLs while retaining attemptID", async () => {
		const client = createKiloAccountClient(
			await listen([], {}, {}, {}, true, {}, undefined, {
				status: "pending",
				attemptID: "org-bad-url",
				kind: "device",
				url: "javascript:alert(1)",
				code: "BCDF-GHJK",
				expiresAt: 1_900_000_000_000,
			}),
		);

		const err = await client
			.startOrganization("org-kilo", new AbortController().signal)
			.catch((error: unknown) => error);
		expect(err).toBeInstanceOf(ManagedInvalidOrganizationStartResponse);
		expect((err as ManagedInvalidOrganizationStartResponse).attemptID).toBe("org-bad-url");
	});

	it("maps organization switch failures into typed retryable and non-retryable errors", async () => {
		const unauthorized = createKiloAccountClient(
			await listen([], {}, { orgStart: { status: 401, body: { message: "inactive" } } }),
		);
		await expect(
			unauthorized.startOrganization("org-kilo", new AbortController().signal),
		).rejects.toBeInstanceOf(KiloUnauthorizedError);

		const locked = createKiloAccountClient(
			await listen(
				[],
				{},
				{
					orgStart: {
						status: 409,
						body: { reason: "organization_locked", message: "Account is locked to Kilo." },
					},
				},
			),
		);
		const lockedErr = await locked
			.startOrganization(null, new AbortController().signal)
			.catch((error: unknown) => error);
		expect(lockedErr).toBeInstanceOf(ManagedOrganizationError);
		expect((lockedErr as ManagedOrganizationError).retryable).toBe(false);

		const mismatch = createKiloAccountClient(
			await listen([], {}, { orgComplete: { status: 409, body: { error: "account_mismatch" } } }),
		);
		await expect(
			mismatch.completeOrganization("org-att-1", new AbortController().signal),
		).rejects.toBeInstanceOf(ManagedAccountMismatch);

		const goneCancel = createKiloAccountClient(
			await listen([], {}, { orgCancel: { status: 409, body: { error: "invalid_request" } } }),
		);
		await expect(goneCancel.cancelOrganization("org-att-1")).resolves.toBeUndefined();

		const blocked = createKiloAccountClient(
			await listen(
				[],
				{},
				{ orgStart: { status: 403, body: { reason: "organization_access_blocked" } } },
			),
		);
		const blockedErr = await blocked
			.startOrganization("org-kilo", new AbortController().signal)
			.catch((error: unknown) => error);
		expect(blockedErr).toBeInstanceOf(ManagedOrganizationError);
		expect((blockedErr as ManagedOrganizationError).retryable).toBe(false);

		const protoKey = createKiloAccountClient(
			await listen([], {}, { orgStart: { status: 409, body: { reason: "constructor" } } }),
		);
		const protoErr = await protoKey
			.startOrganization("org-kilo", new AbortController().signal)
			.catch((error: unknown) => error);
		expect(protoErr).toBeInstanceOf(ManagedOrganizationError);
		expect((protoErr as ManagedOrganizationError).message).toBe(
			"Could not switch Kilo organization (HTTP 409).",
		);

		const badShape = createKiloAccountClient(
			await listen([], {}, {}, {}, true, {}, undefined, {
				status: "pending",
				attemptID: "org-malformed-1",
				kind: "device",
			}),
		);
		const badShapeErr = await badShape
			.startOrganization("org-kilo", new AbortController().signal)
			.catch((error: unknown) => error);
		expect(badShapeErr).toBeInstanceOf(ManagedInvalidOrganizationStartResponse);
		expect((badShapeErr as ManagedInvalidOrganizationStartResponse).attemptID).toBe(
			"org-malformed-1",
		);
	});
});
