import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { afterEach, describe, expect, it, vi } from "vitest";

import type { ServerConnection } from "../../contracts";
import { AccountService } from "./account-service";
import { createKiloAccountClient } from "./kilo-client";
import {
	ManagedRateLimited,
	ManagedSignInInProgress,
	ManagedSignOutFailed,
} from "./managed-errors";

interface Failure {
	readonly status: number;
	readonly body: unknown;
	readonly headers?: Record<string, string>;
}

interface Failures {
	readonly authorize?: Failure;
	readonly callback?: Failure;
	readonly confirm?: Failure;
	readonly cancel?: Failure;
	readonly signOut?: Failure;
}

interface Seen {
	readonly method: string;
	readonly url: string;
	readonly authorization: string | undefined;
	readonly body: unknown;
}

let server: Server | undefined;

async function listen(
	seen: Seen[],
	authorizeBody: unknown,
	failures: Failures = {},
	authStatus: unknown = { authenticated: false },
	callbackBody: unknown = true,
): Promise<ServerConnection> {
	server = createServer(async (request: IncomingMessage, response) => {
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
				: path === "/provider/kilo/oauth/callback"
					? failures.callback
					: path === "/provider/kilo/oauth/confirm"
						? failures.confirm
						: path === "/provider/kilo/oauth" && request.method === "DELETE"
							? failures.cancel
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
		else if (path === "/provider/kilo/oauth/callback") response.end(JSON.stringify(callbackBody));
		else if (path === "/provider/kilo/oauth/confirm") response.end(JSON.stringify(callbackBody));
		else if (path === "/kilo/auth-status") response.end(JSON.stringify(authStatus));
		else if (path === "/provider/kilo/oauth" && request.method === "DELETE") response.end("true");
		else if (path.startsWith("/auth/") && request.method === "DELETE") response.end("true");
		else {
			response.statusCode = 404;
			response.end(JSON.stringify({ message: "not found" }));
		}
	});
	await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
	const address = server.address() as AddressInfo;
	return {
		baseUrl: `http://127.0.0.1:${address.port}`,
		username: "kilo",
		password: "server-password",
		version: "7.8.40",
		globalDirectory: "/home",
		gatewayOrigin: "https://api.kilo.ai",
	};
}

afterEach(() => {
	server?.close();
	server = undefined;
});

describe("the Kilo account client's managed attempt bridge", () => {
	it("returns no attempt id when the server does not send one", async () => {
		const seen: Seen[] = [];
		const client = createKiloAccountClient(
			await listen(seen, {
				url: "https://app.kilo.ai/device",
				method: "auto",
				instructions: "code: ABCD-1234",
			}),
		);

		await expect(client.authorize()).resolves.toEqual({
			url: "https://app.kilo.ai/device",
			instructions: "code: ABCD-1234",
		});
	});

	it("returns the attempt id the server sends and ignores a non-string one", async () => {
		const seen: Seen[] = [];
		const client = createKiloAccountClient(
			await listen(seen, {
				url: "https://app.kilo.ai/device",
				method: "auto",
				instructions: "",
				attemptID: "attempt-1",
			}),
		);
		await expect(client.authorize()).resolves.toMatchObject({ attemptID: "attempt-1" });

		const other = createKiloAccountClient(
			await listen([], {
				url: "https://app.kilo.ai/device",
				method: "auto",
				instructions: "",
				attemptID: 7,
			}),
		);
		await expect(other.authorize()).resolves.not.toHaveProperty("attemptID");
	});

	it("echoes the attempt id in the callback body and never in a legacy callback", async () => {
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
		await client.callback(new AbortController().signal);

		const callbacks = seen.filter((entry) => entry.url.startsWith("/provider/kilo/oauth/callback"));
		expect(callbacks).toHaveLength(2);
		expect(callbacks[0]?.body).toEqual({ method: 0, attemptID: "attempt-2" });
		expect(callbacks[1]?.body).toEqual({ method: 0 });
		expect(callbacks.every((entry) => entry.authorization?.startsWith("Basic "))).toBe(true);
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

	it("reports a failed cancel instead of pretending the attempt ended", async () => {
		const seen: Seen[] = [];
		const connection = await listen(seen, {});
		const client = createKiloAccountClient({ ...connection, baseUrl: "http://127.0.0.1:1" });

		await expect(client.cancel("attempt-4")).rejects.toThrow();
	});

	it.each([
		{ status: 409, body: { error: "invalid_request" }, gone: true },
		{ status: 400, body: { error: "invalid_request" }, gone: false },
		{ status: 409, body: { name: "BadRequest", data: { reason: "invalid_request" } }, gone: false },
		{ status: 409, body: { error: "revocation_pending" }, gone: false },
	])("requires the exact terminal cancellation response (%j)", async ({ status, body, gone }) => {
		const client = createKiloAccountClient(await listen([], {}, { cancel: { status, body } }));
		const cancellation = client.cancel("attempt-gone");
		if (gone) await expect(cancellation).resolves.toBeUndefined();
		else await expect(cancellation).rejects.toThrow(`HTTP ${status}`);
	});

	it("settles a known initial browser denial without replay", async () => {
		const seen: Seen[] = [];
		const client = createKiloAccountClient(
			await listen(
				seen,
				{ url: "https://app.kilo.ai/device", attemptID: "attempt-denied" },
				{
					callback: {
						status: 400,
						body: { name: "ProviderAuthOauthCallbackFailed", data: { reason: "denied" } },
					},
				},
			),
		);
		const service = new AccountService({
			client: () => client,
			onChange: vi.fn(),
			onSignedIn: vi.fn(),
			onSignedOut: vi.fn(),
			focusApp: vi.fn(),
		});
		service.setConnection("connected");
		await expect(service.signIn()).resolves.toEqual({ signedIn: false });
		expect(service.state.deviceSignIn).toEqual({
			status: "error",
			error: "Kilo browser sign-in was denied.",
		});
		expect(seen.filter(({ url }) => url.startsWith("/provider/kilo/oauth/callback"))).toHaveLength(
			1,
		);
		expect(seen.some(({ method }) => method === "DELETE")).toBe(false);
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

	it("leaves a legacy rate limit as the generic failure", async () => {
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

	it("accepts the CLI's sign_in_in_progress reason and rejects the old misspelling", async () => {
		const seen: Seen[] = [];
		const client = createKiloAccountClient(
			await listen(
				seen,
				{},
				{},
				{
					authenticated: false,
					uts: { state: "failed", reason: "sign_in_in_progress" },
				},
			),
		);
		await expect(client.authStatus()).resolves.toEqual({
			authenticated: false,
			oauth: false,
			managedWire: true,
			managed: { state: "failed", reason: "sign_in_in_progress" },
		});

		const old = createKiloAccountClient(
			await listen(
				seen,
				{},
				{},
				{
					authenticated: false,
					uts: { state: "failed", reason: "sign_in_progress" },
				},
			),
		);
		await expect(old.authStatus()).resolves.toEqual({
			authenticated: false,
			oauth: false,
			managedWire: true,
		});
	});

	it("keeps a managed account mismatch as a typed failure", async () => {
		const client = createKiloAccountClient(
			await listen(
				[],
				{},
				{},
				{ authenticated: false, uts: { state: "failed", reason: "account_mismatch" } },
			),
		);
		await expect(client.authStatus()).resolves.toMatchObject({
			managed: { state: "failed", reason: "account_mismatch" },
		});
	});

	it("returns the held account projection and confirms that exact attempt", async () => {
		const projection = {
			displayName: "Ada Lovelace",
			account: { email: "ada@example.com", name: "Ada Lovelace" },
			confirmationRequired: true,
		};
		const seen: Seen[] = [];
		const client = createKiloAccountClient(
			await listen(
				seen,
				{ url: "https://app.kilo.ai/device", instructions: "", attemptID: "attempt-confirm" },
				{},
				undefined,
				projection,
			),
		);

		const { attemptID } = await client.authorize();
		await expect(client.callback(new AbortController().signal, attemptID)).resolves.toEqual(
			projection,
		);
		await expect(client.confirm("attempt-confirm")).resolves.toEqual(projection);
		expect(
			seen.find((entry) => entry.url.startsWith("/provider/kilo/oauth/confirm")),
		).toMatchObject({ method: "POST", body: { attemptID: "attempt-confirm" } });
	});

	it("does not trust a callback body that is not the managed projection", async () => {
		const seen: Seen[] = [];
		const client = createKiloAccountClient(
			await listen(
				seen,
				{ url: "https://app.kilo.ai/device", instructions: "", attemptID: "attempt-bad" },
				{},
				undefined,
				{ displayName: 7 },
			),
		);

		await expect(client.callback(new AbortController().signal, "attempt-bad")).rejects.toThrow(
			"Kilo did not return a sign-in result.",
		);
	});

	it("accepts a held account whose name is null", async () => {
		const projection = {
			displayName: "Ada Lovelace",
			account: { email: "ada@example.com", name: null },
			confirmationRequired: true,
		};
		const client = createKiloAccountClient(
			await listen(
				[],
				{ url: "https://app.kilo.ai/device", instructions: "", attemptID: "attempt-null" },
				{},
				undefined,
				projection,
			),
		);

		await expect(client.callback(new AbortController().signal, "attempt-null")).resolves.toEqual(
			projection,
		);
	});

	it("reports a known account mismatch instead of completing", async () => {
		const seen: Seen[] = [];
		const client = createKiloAccountClient(
			await listen(
				seen,
				{},
				{ callback: { status: 409, body: { error: "account_mismatch" } } },
				undefined,
				true,
			),
		);

		await expect(client.callback(new AbortController().signal, "attempt-mismatch")).rejects.toThrow(
			"That is a different Kilo account. This device stays disconnected.",
		);
	});

	it.each(["expired", "cancelled", "invalid_request"])(
		"settles a terminal callback replay (%s) and starts a fresh explicit reconnect",
		async (reason) => {
			const seen: Seen[] = [];
			const requests = (action: string) =>
				seen
					.filter(({ url }) => url.startsWith(`/provider/kilo/oauth/${action}?`))
					.map(({ body }) => body);
			const authorize = { url: "http://127.0.0.1/device", instructions: "", attemptID: "old" };
			const failures: { callback?: Failure; confirm: Failure } = {
				confirm: { status: 409, body: { error: "account_busy" } },
			};
			const client = createKiloAccountClient(
				await listen(
					seen,
					authorize,
					failures,
					{ authenticated: false, legacyAccount: true, uts: { state: "signed_out" } },
					{
						displayName: "Fixture Account",
						account: { email: "fixture@example.test" },
						confirmationRequired: true,
					},
				),
			);
			const onSignedIn = vi.fn();
			const service = new AccountService({
				client: () => client,
				onChange: () => {},
				onSignedIn,
				onSignedOut: () => {},
				focusApp: () => {},
			});
			service.setConnection("connected");
			await vi.waitFor(() => expect(service.state.legacyAccount).toBe(true));
			const first = service.reconnect();
			try {
				await vi.waitFor(() => expect(service.state.deviceSignIn.status).toBe("confirming"));
				failures.callback = {
					status: 400,
					body: { name: "ProviderAuthOauthCallbackFailed", data: { reason } },
				};
				await service.confirmSignIn("old");
				await vi.waitFor(() => expect(service.state.deviceSignIn.status).toBe("error"));
				await expect(first).resolves.toEqual({ signedIn: false });
				expect(service.state.deviceSignIn).toMatchObject({ reconnect: true });
				expect(service.state.deviceSignIn).not.toHaveProperty("attemptID");
				expect(onSignedIn).not.toHaveBeenCalled();
				await service.confirmSignIn("old");
				expect(requests("confirm")).toEqual([{ attemptID: "old" }]);

				delete failures.callback;
				authorize.attemptID = "fresh";
				const fresh = service.reconnect();
				await vi.waitFor(() =>
					expect(service.state.deviceSignIn).toMatchObject({
						status: "confirming",
						attemptID: "fresh",
					}),
				);
				await service.confirmSignIn("old");
				expect(requests("confirm")).toEqual([{ attemptID: "old" }]);
				expect(requests("authorize")).toEqual([
					{ method: 0, flow: "device", reconnect: true },
					{ method: 0, flow: "device", reconnect: true },
				]);
				expect(requests("callback")).toEqual([
					{ method: 0, attemptID: "old" },
					{ method: 0, attemptID: "old" },
					{ method: 0, attemptID: "fresh" },
				]);
				await service.cancelSignIn();
				await expect(fresh).resolves.toEqual({ signedIn: false });
			} finally {
				service.setConnection("unavailable");
			}
		},
	);

	it("reports account_busy from confirm without asserting the attempt ended", async () => {
		const seen: Seen[] = [];
		const client = createKiloAccountClient(
			await listen(
				seen,
				{},
				{ confirm: { status: 409, body: { error: "account_busy" } } },
				undefined,
				true,
			),
		);

		await expect(client.confirm("attempt-stale")).rejects.toThrow(
			"Kilo could not confirm this account. Try again.",
		);
	});

	it("reports the legacy auth-entry marker by presence only", async () => {
		const legacy = createKiloAccountClient(
			await listen(
				[],
				{},
				{},
				{ authenticated: false, legacyAccount: true, uts: { state: "signed_out" } },
			),
		);
		await expect(legacy.authStatus()).resolves.toMatchObject({ legacyAccount: true });

		const missing = createKiloAccountClient(
			await listen([], {}, {}, { authenticated: false, uts: { state: "signed_out" } }),
		);
		await expect(missing.authStatus()).resolves.not.toHaveProperty("legacyAccount");
	});

	it("sends the explicit reconnect capability only when asked", async () => {
		const seen: Seen[] = [];
		const client = createKiloAccountClient(
			await listen(seen, { url: "https://x", instructions: "" }),
		);

		await client.authorize();
		await client.authorize({ reconnect: true });

		const authorizes = seen.filter((entry) =>
			entry.url.startsWith("/provider/kilo/oauth/authorize"),
		);
		expect(authorizes[0]?.body).toMatchObject({ method: 0 });
		expect(authorizes[0]?.body).not.toHaveProperty("reconnect");
		expect(authorizes[1]?.body).toMatchObject({ method: 0, flow: "device", reconnect: true });
	});

	it("turns a concurrent managed sign-in into its own message", async () => {
		const seen: Seen[] = [];
		const client = createKiloAccountClient(
			await listen(
				seen,
				{},
				{ authorize: { status: 409, body: { error: "sign_in_in_progress" } } },
			),
		);

		const failure = await client.authorize().catch((error: unknown) => error);

		expect(failure).toBeInstanceOf(ManagedSignInInProgress);
		expect((failure as Error).message).toBe("A Kilo sign-in is already in progress.");
	});

	it("leaves the old sign_in_progress authorize reason generic", async () => {
		const seen: Seen[] = [];
		const client = createKiloAccountClient(
			await listen(seen, {}, { authorize: { status: 409, body: { error: "sign_in_progress" } } }),
		);

		await expect(client.authorize()).rejects.not.toBeInstanceOf(ManagedSignInInProgress);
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

	it("keeps a legacy sign-out failure generic", async () => {
		const seen: Seen[] = [];
		const client = createKiloAccountClient(
			await listen(seen, {}, { signOut: { status: 500, body: { message: "server failed" } } }),
		);

		await expect(client.signOut()).rejects.not.toBeInstanceOf(ManagedSignOutFailed);
	});
});
