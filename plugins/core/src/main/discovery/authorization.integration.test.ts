import { createHash } from "node:crypto";

import { KernelKeychain, KernelOs } from "@kilo-desktop/kernel";
import { createMainKernel } from "@kilo-desktop/kernel/main";
import { createMemoryStorage, createTestHost, testPlugin } from "@kilo-desktop/kernel/testing";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";

import manifest from "../../../plugin.json";
import { createAuthorization } from "./authorization";

const owner = "account:org";
const signal = new AbortController().signal;

afterEach(() => {
	vi.unstubAllEnvs();
	vi.useRealTimers();
});

async function callback(url: string, params: Record<string, string>) {
	const request = new URL(url).searchParams;
	const target = new URL(request.get("redirect_uri")!);
	target.search = new URLSearchParams({ state: request.get("state")!, ...params }).toString();
	const response = await fetch(target);
	await response.text();
	return response.status;
}

async function boot() {
	const fetch = vi.fn<typeof globalThis.fetch>();
	const openExternal = vi.fn<({ url }: { url: string }) => Promise<boolean>>();
	openExternal.mockImplementation(
		async ({ url }) => (await callback(url, { code: "temporary" })) === 200,
	);
	const storage = createMemoryStorage("/profile/kilo.core");
	const keychain = new Map<string, string>();
	const writeKey = vi.fn((key: string, value: string) => {
		keychain.set(key, value);
	});
	const main = createMainKernel({
		host: createTestHost(),
		registrations: [testPlugin(manifest.id, { manifest: { permissions: manifest.permissions } })],
		hostServices: () => ({ storage, net: { fetch } }),
	});
	main.kernelSdk.domainObjects.provide(KernelKeychain, () => ({
		initialState: {},
		methods: {
			get: ({ key }) => keychain.get(key) ?? null,
			set: ({ key, value }) => writeKey(key, value),
			delete: ({ key }) => {
				keychain.delete(key);
			},
		},
	}));
	main.kernelSdk.domainObjects.provide(KernelOs, () => ({
		initialState: {},
		methods: {
			openExternal,
			showItemInFolder: () => {},
			showLogs: () => ({ revealed: false }),
			logFilePath: () => "",
		},
	}));
	await main.start();
	onTestFinished(() => main.stop());
	const sdk = main.sdkFor(manifest.id);
	return { auth: createAuthorization(sdk), sdk, fetch, openExternal, keychain, storage, writeKey };
}

it("requires a Kilo Slack registration before opening the browser", async () => {
	vi.stubEnv("VITE_KILO_SLACK_CLIENT_ID", "");
	const { auth, fetch, openExternal } = await boot();
	await expect(auth.connect(owner, "slack", signal)).rejects.toThrow(/Kilo.*Slack.*registration/);
	expect(openExternal).not.toHaveBeenCalled();
	expect(fetch).not.toHaveBeenCalled();
});

it("exchanges Slack user PKCE and reuses only the same owner's protected grant with actual scopes", async () => {
	vi.stubEnv("VITE_KILO_SLACK_CLIENT_ID", "123.456");
	const { auth, fetch, openExternal, sdk, keychain, storage } = await boot();
	fetch.mockResolvedValueOnce(
		Response.json({
			ok: true,
			token_type: "Bearer",
			access_token: "user-token",
			refresh_token: "rotation-secret",
			scope: "search:read.public,channels:history",
			user_id: "U1",
			team: { id: "T1", name: "Example" },
		}),
	);
	const grant = await auth.connect(owner, "slack", signal);
	const url = new URL(openExternal.mock.calls[0]![0].url);
	expect(url.origin + url.pathname).toBe("https://slack.com/oauth/v2_user/authorize");
	expect(url.searchParams.get("client_id")).toBe("123.456");
	expect(url.searchParams.get("state")?.length).toBeGreaterThanOrEqual(32);
	expect(url.searchParams.get("scope")?.split(" ")).toEqual(
		expect.arrayContaining([
			"search:read.im",
			"search:read.mpim",
			"im:history",
			"mpim:history",
			"search:read.private",
		]),
	);
	expect(url.searchParams.get("scope")).not.toContain("write");
	const [endpoint, init] = fetch.mock.calls[0]!;
	expect(String(endpoint)).toBe("https://slack.com/api/oauth.v2.user.access");
	const body = new URLSearchParams(await new Request(endpoint, init).text());
	expect(body.get("code")).toBe("temporary");
	expect(body.get("client_secret")).toBeNull();
	expect(body.get("redirect_uri")).toBe(url.searchParams.get("redirect_uri"));
	expect(url.searchParams.get("code_challenge_method")).toBe("S256");
	expect(url.searchParams.get("code_challenge")).toBe(
		createHash("sha256").update(body.get("code_verifier")!).digest("base64url"),
	);
	expect(grant).toEqual({
		token: "user-token",
		accountId: "T1:U1",
		label: "Example",
		scopes: ["search:read.public", "channels:history"],
	});
	const next = createAuthorization(sdk);
	expect(JSON.stringify([...storage.saved])).not.toMatch(/user-token|rotation-secret|account:org/);
	expect(keychain.size).toBe(1);
	await expect(next.get("account:other", "slack", signal)).resolves.toBeNull();
	await expect(next.get(owner, "jira", signal)).resolves.toBeNull();
	await expect(next.connect(owner, "slack", signal)).resolves.toEqual(grant);
	expect(openExternal).toHaveBeenCalledTimes(1);
	expect(fetch).toHaveBeenCalledTimes(1);
	await next.disconnect(owner, "slack");
	expect(keychain.size).toBe(0);
	await expect(auth.get(owner, "slack", signal)).resolves.toBeNull();
});

const resource = "https://mcp.atlassian.com/v2/mcp";
const issuer = "https://auth.atlassian.com/testIssuer";
const jiraScope =
	"read:me read:account offline_access read:jira:agent-interface search:jira:agent-interface";

function jiraOAuth(
	fetch: Awaited<ReturnType<typeof boot>>["fetch"],
	metadata: Record<string, unknown> = {},
) {
	fetch
		.mockResolvedValueOnce(Response.json({ resource, authorization_servers: [issuer] }))
		.mockResolvedValueOnce(
			Response.json({
				issuer,
				authorization_endpoint: "https://auth.atlassian.com/authorize",
				token_endpoint: "https://auth.atlassian.com/oauth/token",
				registration_endpoint: `${issuer}/dcr/register`,
				response_types_supported: ["code"],
				code_challenge_methods_supported: ["S256"],
				token_endpoint_auth_methods_supported: ["none"],
				...metadata,
			}),
		)
		.mockImplementationOnce(async (url, init) =>
			Response.json(
				{
					...(await new Request(url, init).json()),
					client_id: "native-client",
				},
				{ status: 201 },
			),
		);
}

it("registers a public client with Jira's v2 issuer and binds PKCE and read scopes to the MCP resource", async () => {
	const { auth, fetch, openExternal, sdk } = await boot();
	jiraOAuth(fetch);
	fetch.mockResolvedValueOnce(
		Response.json({ token_type: "bearer", access_token: "jira-token", expires_in: 3600 }),
	);
	const grant = await auth.connect(owner, "jira", signal);
	expect(fetch.mock.calls.map(([endpoint]) => String(endpoint))).toEqual([
		"https://mcp.atlassian.com/.well-known/oauth-protected-resource/v2/mcp",
		"https://auth.atlassian.com/.well-known/oauth-authorization-server/testIssuer",
		`${issuer}/dcr/register`,
		"https://auth.atlassian.com/oauth/token",
	]);
	const url = new URL(openExternal.mock.calls[0]![0].url);
	expect(url.origin + url.pathname).toBe("https://auth.atlassian.com/authorize");
	expect(url.searchParams.get("resource")).toBe(resource);
	expect(url.searchParams.get("scope")).toBe(jiraScope);
	expect(url.searchParams.get("client_id")).toBe("native-client");
	const redirect = url.searchParams.get("redirect_uri");
	expect(redirect).toMatch(/^http:\/\/127\.0\.0\.1:\d+\//);
	const registration = new Request(...fetch.mock.calls[2]!);
	expect(await registration.json()).toMatchObject({
		client_name: "Kilo Desktop",
		redirect_uris: [redirect],
		token_endpoint_auth_method: "none",
		grant_types: ["authorization_code", "refresh_token"],
		scope: jiraScope,
	});
	const body = new URLSearchParams(await new Request(...fetch.mock.calls[3]!).text());
	expect(body.get("client_id")).toBe("native-client");
	expect(body.get("resource")).toBe(resource);
	expect(body.get("redirect_uri")).toBe(redirect);
	expect(url.searchParams.get("code_challenge")).toBe(
		createHash("sha256").update(body.get("code_verifier")!).digest("base64url"),
	);
	expect(grant).toEqual({
		token: "jira-token",
		accountId: expect.any(String),
		label: "Jira",
		scopes: jiraScope.split(" "),
	});
	expect(grant.accountId).not.toContain("jira-token");
	await expect(createAuthorization(sdk).get(owner, "jira", signal)).resolves.toEqual(grant);
});

it("serializes refreshes, persists rotated credentials, and forgets revoked grants without opening a browser", async () => {
	const { auth, fetch, openExternal, sdk, keychain } = await boot();
	jiraOAuth(fetch);
	fetch
		.mockResolvedValueOnce(
			Response.json({
				token_type: "Bearer",
				access_token: "first",
				refresh_token: "rotation-one",
				expires_in: 3600,
			}),
		)
		.mockResolvedValueOnce(
			Response.json({
				token_type: "Bearer",
				access_token: "second",
				refresh_token: "rotation-two",
				expires_in: 3600,
			}),
		)
		.mockResolvedValueOnce(Response.json({ error: "invalid_grant" }, { status: 400 }));
	const first = await auth.connect(owner, "jira", signal);
	vi.setSystemTime(Date.now() + 3600_000);
	const refreshed = { ...first, token: "second" };
	await expect(
		Promise.all([auth.get(owner, "jira", signal), auth.get(owner, "jira", signal)]),
	).resolves.toEqual([refreshed, refreshed]);
	const next = createAuthorization(sdk);
	await expect(next.get(owner, "jira", signal)).resolves.toEqual(refreshed);
	vi.setSystemTime(Date.now() + 3600_000);
	await expect(next.get(owner, "jira", signal)).resolves.toBeNull();
	expect(keychain.size).toBe(0);
	expect(openExternal).toHaveBeenCalledTimes(1);
	const rotations = await Promise.all(
		fetch.mock.calls.slice(4).map(async (args) => {
			const request = new Request(...args);
			expect(request.url).toBe("https://auth.atlassian.com/oauth/token");
			const params = new URLSearchParams(await request.text());
			expect(params.get("grant_type")).toBe("refresh_token");
			expect(params.get("resource")).toBe(resource);
			expect(params.get("client_id")).toBe("native-client");
			return params.get("refresh_token");
		}),
	);
	expect(rotations).toEqual(["rotation-one", "rotation-two"]);
});

it.each(["abort", "disconnect", "timeout"])(
	"rejects the wrong state and closes the loopback listener on %s",
	async (stop) => {
		vi.stubEnv("VITE_KILO_SLACK_CLIENT_ID", "123.456");
		const { auth, openExternal, fetch, keychain } = await boot();
		openExternal.mockResolvedValueOnce(true);
		const controller = new AbortController();
		if (stop === "timeout") vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		const pending = auth
			.connect(owner, "slack", controller.signal)
			.catch((error: unknown) => error);
		await vi.waitFor(() => expect(openExternal).toHaveBeenCalled());
		const url = openExternal.mock.calls[0]![0].url;
		expect(await callback(url, { code: "wrong", state: "forged" })).toBe(400);
		if (stop === "abort") controller.abort(new Error("private reason"));
		if (stop === "disconnect") await auth.disconnect(owner, "slack");
		if (stop === "timeout") await vi.advanceTimersByTimeAsync(300_000);
		const error = await pending;
		expect(error).toMatchObject(stop === "timeout" ? { code: "TIMEOUT" } : { name: "AbortError" });
		expect(String(error)).not.toContain("private reason");
		await expect(callback(url, { code: "late" })).rejects.toThrow();
		expect(fetch).not.toHaveBeenCalled();
		expect(keychain.size).toBe(0);
	},
);

it.each([
	{ ok: false, error: "pkce_not_allowed", error_description: "private server text" },
	{
		ok: true,
		token_type: "Bearer",
		access_token: "private-token",
		scope: "search:read.public,chat:write",
	},
	{ ok: true, token_type: "Bearer", access_token: "private-token", scope: "users:read" },
])("does not retain or expose ineligible Slack OAuth responses", async (response) => {
	vi.stubEnv("VITE_KILO_SLACK_CLIENT_ID", "123.456");
	const { auth, fetch, keychain } = await boot();
	fetch.mockResolvedValueOnce(Response.json(response));
	const attempt = auth.connect(owner, "slack", signal);
	await expect(attempt).rejects.toThrow(response.ok ? /read access/ : /Slack.*PKCE/);
	await expect(attempt).rejects.not.toThrow(/private/);
	expect(keychain.size).toBe(0);
});

it("fails closed when the OS cannot protect a new grant and never leaks the storage error", async () => {
	vi.stubEnv("VITE_KILO_SLACK_CLIENT_ID", "123.456");
	const { auth, fetch, writeKey, storage } = await boot();
	writeKey.mockImplementationOnce(() => {
		throw new Error("private details");
	});
	fetch.mockResolvedValueOnce(
		Response.json({
			ok: true,
			token_type: "Bearer",
			access_token: "private-token",
			scope: "search:read.public",
		}),
	);
	const attempt = auth.connect(owner, "slack", signal);
	await expect(attempt).rejects.toThrow(/keychain/i);
	await expect(attempt).rejects.not.toThrow(/private/);
	await expect(auth.get(owner, "slack", signal)).resolves.toBeNull();
	expect(JSON.stringify([...storage.saved])).not.toContain("private-token");
});

it("rejects a redirected Jira token endpoint before registration", async () => {
	const { auth, fetch, openExternal } = await boot();
	jiraOAuth(fetch, { token_endpoint: "https://auth.atlassian.com.example.org/oauth/token" });
	await expect(auth.connect(owner, "jira", signal)).rejects.toMatchObject({ code: "UNAVAILABLE" });
	expect(fetch).toHaveBeenCalledTimes(2);
	expect(openExternal).not.toHaveBeenCalled();
});

it("does not redeem a code without the advertised issuer, even with the correct state", async () => {
	const { auth, fetch } = await boot();
	jiraOAuth(fetch, { authorization_response_iss_parameter_supported: true });
	await expect(auth.connect(owner, "jira", signal)).rejects.toThrow();
	expect(fetch).toHaveBeenCalledTimes(3);
});

it("cannot refresh a Slack workspace into a different account or reuse a different app's grant", async () => {
	vi.stubEnv("VITE_KILO_SLACK_CLIENT_ID", "123.456");
	const { auth, fetch, sdk } = await boot();
	const initial = {
		ok: true,
		token_type: "Bearer",
		access_token: "user-token",
		refresh_token: "private-token",
		expires_in: 3600,
		scope: "search:read.im",
		user_id: "U1",
		team: { id: "T1" },
	};
	fetch
		.mockResolvedValueOnce(Response.json(initial))
		.mockResolvedValueOnce(Response.json({ ...initial, user_id: "U2" }));
	await auth.connect(owner, "slack", signal);
	vi.stubEnv("VITE_KILO_SLACK_CLIENT_ID", "123.457");
	await expect(createAuthorization(sdk).get(owner, "slack", signal)).resolves.toBeNull();
	vi.setSystemTime(Date.now() + 3_600_000);
	await expect(auth.get(owner, "slack", signal)).resolves.toBeNull();
});

it("does not redeem a code on a denied consent callback or echo the response", async () => {
	vi.stubEnv("VITE_KILO_SLACK_CLIENT_ID", "123.456");
	const { auth, fetch, openExternal } = await boot();
	openExternal.mockImplementationOnce(async ({ url }) => {
		await callback(url, {
			code: "temporary",
			error: "access_denied",
			error_description: "private",
		});
		return true;
	});
	const attempt = auth.connect(owner, "slack", signal);
	await expect(attempt).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
	await expect(attempt).rejects.not.toThrow(/private|temporary/);
	expect(fetch).not.toHaveBeenCalled();
});

it("requires fresh consent if an encrypted grant was copied from another organization", async () => {
	vi.stubEnv("VITE_KILO_SLACK_CLIENT_ID", "123.456");
	const { auth, fetch, storage } = await boot();
	for (const org of [owner, "account:other"]) {
		fetch.mockResolvedValueOnce(
			Response.json({
				ok: true,
				token_type: "Bearer",
				access_token: `grant-${org}`,
				scope: "search:read.public",
			}),
		);
		await auth.connect(org, "slack", signal);
	}
	const [first, second] = [...storage.saved.keys()];
	storage.saved.set(first!, storage.saved.get(second!)!);
	await expect(auth.get(owner, "slack", signal)).resolves.toBeNull();
	await expect(auth.get("account:other", "slack", signal)).resolves.toMatchObject({
		token: "grant-account:other",
	});
});
