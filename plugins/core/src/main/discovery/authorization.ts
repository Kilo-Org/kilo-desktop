/**
 * Core owns one managed grant per account + org and source. Serialize operations
 * for each grant: two consumers must never spend the same rotating refresh token.
 * Only connect may open the system browser. Client and refresh credentials never
 * leave this module's protected storage boundary.
 */
import { randomUUID } from "node:crypto";

import { KernelError, mainHost, type PluginSdk } from "@kilo-desktop/kernel";
import {
	discoverAuthorizationServerMetadata,
	discoverOAuthProtectedResourceMetadata,
	registerClient,
} from "@modelcontextprotocol/client";
import { z } from "zod";

import type { DiscoverySource } from "../../contracts";
import { authorizationCode } from "./authorization-callback";
import { grantStore, type SavedGrant } from "./authorization-storage";

/** Sources Kilo signs in to itself. GitHub access belongs to the GitHub CLI. */
type Source = Exclude<DiscoverySource, "github">;
/** Permission to read a source. GitHub's has no token: the GitHub CLI keeps it. */
export type Grant = { token?: string; accountId: string; label: string; scopes: string[] };
type Store = ReturnType<typeof grantStore>;

const slackMessages = new Set([
	"search:read.public",
	"search:read.private",
	"search:read.im",
	"search:read.mpim",
	"channels:history",
	"groups:history",
	"im:history",
	"mpim:history",
]);
const slackScopes = new Set([
	...slackMessages,
	"search:read.users",
	"users:read",
	"channels:read",
	"groups:read",
	"im:read",
	"mpim:read",
]);
// TODO: remove before merge. Claude Code's public Slack client, for branch testing only
// until Kilo's own Slack app exists. Slack only accepts its registered redirect.
// https://gist.github.com/cometkim/e2becff59aed05e7663518d736e01777
const temporarySlackClient = {
	clientId: "1601185624273.8899143856786",
	redirectUri: "http://localhost:3118/callback",
};
const slackMetadata = {
	issuer: "https://mcp.slack.com",
	authorization_endpoint: "https://slack.com/oauth/v2_user/authorize",
	token_endpoint: "https://slack.com/api/oauth.v2.user.access",
	response_types_supported: ["code"],
	code_challenge_methods_supported: ["S256"],
};
const jiraResource = "https://mcp.atlassian.com/v2/mcp";
const jiraTokenEndpoint = "https://auth.atlassian.com/oauth/token";
const jiraIssues = new Set(["read:jira:agent-interface", "search:jira:agent-interface"]);
const jiraScopes = new Set(["read:me", "read:account", "offline_access", ...jiraIssues]);

function eligible(source: Source, scopes: string[]) {
	const allowed = source === "slack" ? slackScopes : jiraScopes;
	const reads = source === "slack" ? slackMessages : jiraIssues;
	return scopes.every((scope) => allowed.has(scope)) && scopes.some((scope) => reads.has(scope));
}

function oauthFetch(sdk: PluginSdk, signal: AbortSignal): typeof fetch {
	return (input, init) => {
		signal.throwIfAborted();
		return mainHost(sdk)
			.net.fetch(input, { ...init, signal, redirect: "error", credentials: "omit" })
			.catch(() => {
				throw new KernelError("UNAVAILABLE", "Could not reach the sign-in service.");
			});
	};
}

async function registerJira(sdk: PluginSdk, redirectUri: string, signal: AbortSignal) {
	const fetchFn = oauthFetch(sdk, signal);
	const resource = await discoverOAuthProtectedResourceMetadata(jiraResource, {}, fetchFn);
	const issuer = resource.authorization_servers?.[0];
	// The root metadata is for v1. Only trust the v2 resource's Atlassian Identity issuer.
	if (
		resource.resource !== jiraResource ||
		!issuer ||
		!/^https:\/\/auth\.atlassian\.com\/[\w-]+$/.test(issuer)
	) {
		throw new KernelError("UNAVAILABLE", "Could not verify the Jira sign-in service.");
	}
	const metadata = await discoverAuthorizationServerMetadata(issuer, { fetchFn });
	if (
		metadata?.authorization_endpoint !== "https://auth.atlassian.com/authorize" ||
		metadata.token_endpoint !== jiraTokenEndpoint ||
		metadata.registration_endpoint !== `${issuer}/dcr/register` ||
		!metadata.code_challenge_methods_supported?.includes("S256") ||
		!metadata.token_endpoint_auth_methods_supported?.includes("none")
	) {
		throw new KernelError("UNAVAILABLE", "Jira sign-in does not support a secure desktop client.");
	}
	const scope = [...jiraScopes].join(" ");
	const client = await registerClient(issuer, {
		metadata,
		fetchFn,
		clientMetadata: {
			client_name: "Kilo Desktop",
			application_type: "native",
			redirect_uris: [redirectUri],
			token_endpoint_auth_method: "none",
			grant_types: ["authorization_code", "refresh_token"],
			response_types: ["code"],
			scope,
		},
	});
	if (
		!client.client_id ||
		!client.redirect_uris.includes(redirectUri) ||
		(client.token_endpoint_auth_method && client.token_endpoint_auth_method !== "none")
	) {
		throw new KernelError("UNAVAILABLE", "Could not register Kilo Desktop with Jira.");
	}
	return { clientId: client.client_id, metadata, resource: jiraResource, scope };
}

const tokenResponse = z.object({
	ok: z.literal(true).optional(),
	token_type: z.string().regex(/^bearer$/i),
	access_token: z.string().regex(/^\S+$/),
	refresh_token: z.string().min(1).optional(),
	expires_in: z.number().positive().optional(),
	scope: z.string().optional(),
	team: z.object({ id: z.string(), name: z.string().optional() }).nullish(),
	user_id: z.string().optional(),
	account_id: z.string().optional(),
	site_name: z.string().optional(),
});

const revoked = new Set([
	"invalid_grant",
	"invalid_client",
	"invalid_refresh_token",
	"token_revoked",
	"token_expired",
	"account_inactive",
]);

async function exchange(
	sdk: PluginSdk,
	source: Source,
	clientId: string,
	body: URLSearchParams,
	signal: AbortSignal,
	previous?: SavedGrant,
): Promise<SavedGrant | null> {
	body.set("client_id", clientId);
	if (source === "jira") body.set("resource", jiraResource);
	const endpoint = source === "slack" ? slackMetadata.token_endpoint : jiraTokenEndpoint;
	const response = await oauthFetch(sdk, signal)(endpoint, { method: "POST", body });
	const json = await response.json();
	signal.throwIfAborted();
	if (previous && revoked.has(json?.error)) return null;
	if (
		source === "slack" &&
		["pkce_not_allowed", "bad_redirect_uri", "invalid_client_id", "bad_client_secret"].includes(
			json?.error,
		)
	) {
		throw new KernelError(
			"UNAVAILABLE",
			"Kilo's Slack app registration must support desktop PKCE.",
		);
	}
	if (!response.ok || json?.error) throw new Error();
	const tokens = tokenResponse.parse(json);
	// RFC 6749 permits omitted unchanged scopes. Never infer initial DM access from a request.
	const granted =
		tokens.scope?.split(/[,\s]+/).filter(Boolean) ??
		previous?.grant.scopes ??
		(source === "jira" ? [...jiraScopes] : []);
	// TODO: remove with temporarySlackClient. Slack can include scopes the user already gave
	// Claude Code, even writes. The token keeps them; the gateway only exposes reads.
	const scopes =
		clientId === temporarySlackClient.clientId
			? granted.filter((scope) => slackScopes.has(scope))
			: granted;
	if (previous) {
		const previousScopes = new Set(previous.grant.scopes);
		if (scopes.some((scope) => !previousScopes.has(scope))) return null;
	}
	if (!eligible(source, scopes)) {
		if (previous) return null;
		sdk.logger.warn("Rejected discovery grant", { source, granted });
		throw new KernelError(
			"PERMISSION_DENIED",
			"The service did not grant the requested read access.",
		);
	}
	const account =
		source === "slack"
			? tokens.team && tokens.user_id && `${tokens.team.id}:${tokens.user_id}`
			: tokens.account_id;
	if (previous && account && account !== previous.grant.accountId) return null;
	return {
		grant: {
			token: tokens.access_token,
			accountId: previous?.grant.accountId ?? (account || randomUUID()),
			label:
				previous?.grant.label ??
				(source === "slack" ? tokens.team?.name || "Slack" : tokens.site_name || "Jira"),
			scopes,
		},
		clientId,
		refreshToken: tokens.refresh_token ?? previous?.refreshToken,
		expiresAt: tokens.expires_in ? Date.now() + tokens.expires_in * 1000 : undefined,
	};
}

export function createAuthorization(sdk: PluginSdk) {
	const slackClientId = import.meta.env.VITE_KILO_SLACK_CLIENT_ID?.trim();
	const slack =
		slackClientId === undefined
			? temporarySlackClient
			: { clientId: slackClientId, redirectUri: "http://localhost:43827/oauth/slack/callback" };
	const pending = new Map<string, { settled: Promise<void>; cancel: AbortController }>();
	async function serialize<T>(
		owner: string,
		source: Source,
		external: AbortSignal | null,
		task: (store: Store, signal: AbortSignal) => Promise<T>,
	): Promise<T> {
		if (!owner.trim()) throw new KernelError("PERMISSION_DENIED", "Sign in to Kilo first.");
		if (external?.aborted) throw new DOMException("Authorization cancelled.", "AbortError");
		const key = `${source}:${owner}`;
		const previous = pending.get(key);
		if (!external) previous?.cancel.abort();
		const cancel = external && previous ? previous.cancel : new AbortController();
		const deadline = new AbortController();
		const timer = setTimeout(() => deadline.abort(), 180_000);
		const signal = AbortSignal.any(
			external ? [external, cancel.signal, deadline.signal] : [deadline.signal],
		);
		const result = (previous?.settled ?? Promise.resolve()).then(() => {
			signal.throwIfAborted();
			return task(grantStore(sdk, owner, source), signal);
		});
		const release = () => {
			if (pending.get(key)?.settled === settled) pending.delete(key);
		};
		const settled = result.then(release, release);
		pending.set(key, { settled, cancel });
		const cancelled = new Promise<never>((_, reject) => {
			const onAbort = () => reject(signal.reason);
			signal.addEventListener("abort", onAbort, { once: true });
			void settled.then(() => signal.removeEventListener("abort", onAbort));
		});
		try {
			return await Promise.race([result, cancelled]);
		} catch (error) {
			if (deadline.signal.aborted)
				throw new KernelError("TIMEOUT", "Authorization timed out. Please try again.");
			if (signal.aborted) throw new DOMException("Authorization cancelled.", "AbortError");
			if (error instanceof KernelError) throw error;
			throw new KernelError("UNAVAILABLE", "Authorization failed. Please try again.");
		} finally {
			clearTimeout(timer);
		}
	}
	async function get(store: Store, source: Source, signal: AbortSignal): Promise<Grant | null> {
		const saved = await store.read();
		signal.throwIfAborted();
		if (
			!saved ||
			(source === "slack" && saved.clientId !== slack.clientId) ||
			!eligible(source, saved.grant.scopes)
		)
			return null;
		if (!saved.expiresAt || saved.expiresAt > Date.now() + (saved.refreshToken ? 60_000 : 0))
			return saved.grant;
		if (saved.refreshToken) {
			const body = new URLSearchParams({
				grant_type: "refresh_token",
				refresh_token: saved.refreshToken,
			});
			const refreshed = await exchange(sdk, source, saved.clientId, body, signal, saved);
			if (refreshed) {
				await store.save(refreshed, signal);
				return refreshed.grant;
			}
		}
		await store.clear();
		return null;
	}
	return {
		get(owner: string, source: Source, external: AbortSignal) {
			return serialize(owner, source, external, (store, signal) => get(store, source, signal));
		},
		connect(owner: string, source: Source, external: AbortSignal): Promise<Grant> {
			return serialize(owner, source, external, async (store, signal) => {
				if (source === "slack" && !/^\d+\.\d+$/.test(slack.clientId)) {
					throw new KernelError("UNAVAILABLE", "Kilo's Slack app registration is not configured.");
				}
				const current = await get(store, source, signal);
				if (current) return current;
				const redirect =
					source === "slack" ? slack.redirectUri : "http://127.0.0.1/oauth/jira/callback";
				const { clientId, body } = await authorizationCode(
					sdk,
					new URL(redirect),
					async (uri) =>
						source === "jira"
							? registerJira(sdk, uri, signal)
							: {
									clientId: slack.clientId,
									metadata: slackMetadata,
									scope: [...slackScopes].join(" "),
								},
					signal,
				);
				const saved = await exchange(sdk, source, clientId, body, signal);
				if (!saved) throw new Error();
				await store.save(saved, signal);
				return saved.grant;
			});
		},
		disconnect(owner: string, source: Source): Promise<void> {
			return serialize(owner, source, null, (store) => store.clear());
		},
	};
}
