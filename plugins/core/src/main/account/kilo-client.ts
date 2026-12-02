import { createKiloClient } from "@kilocode/sdk/v2/client";

import type { KiloProfile, ServerConnection } from "../../contracts";
import { errorMessage, KiloUnauthorizedError, type KiloAccountClient } from "./account-service";
import {
	DEFAULT_RETRY_AFTER_SECONDS,
	ManagedAccountState,
	ManagedAccountMismatch,
	ManagedAttemptEnded,
	ManagedRateLimited,
	ManagedReconnectProjection,
	ManagedSignInInProgress,
	ManagedSignOutFailed,
} from "./managed-errors";

/** The HTTP status the SDK attaches to a failed request (`cause.status`). */
function statusOf(error: unknown): number | undefined {
	const cause = error instanceof Error ? error.cause : undefined;
	const status =
		typeof cause === "object" && cause !== null
			? (cause as { status?: unknown }).status
			: undefined;
	return typeof status === "number" ? status : undefined;
}

const KILO_PROVIDER = "kilo";
/** Kilo's device sign-in method for its own provider. */
const DEVICE_METHOD = 0;

function wireField(body: unknown, key: string): unknown {
	if (typeof body !== "object" || body === null) return undefined;
	return Reflect.has(body, key) ? Reflect.get(body, key) : undefined;
}

function managedReason(body: unknown): string | undefined {
	const root = wireField(body, "error");
	if (typeof root === "string") return root;
	const data = wireField(body, "data");
	const nested = wireField(data, "reason");
	if (typeof nested === "string") return nested;
	const nestedError = wireField(data, "error");
	return typeof nestedError === "string" ? nestedError : undefined;
}

function headerSeconds(value: string | null): number | undefined {
	if (value === null) return undefined;
	const trimmed = value.trim();
	if (/^\d+$/.test(trimmed)) return Number(trimmed);
	const at = Date.parse(trimmed);
	if (Number.isNaN(at)) return undefined;
	return Math.max(0, (at - Date.now()) / 1000);
}

function retryAfterSeconds(body: unknown, response: Response | undefined): number {
	const rootSeconds = wireField(body, "retryAfterSeconds");
	const nestedSeconds = wireField(wireField(body, "data"), "retryAfterSeconds");
	const bodySeconds = typeof rootSeconds === "number" ? rootSeconds : nestedSeconds;
	if (typeof bodySeconds === "number" && Number.isFinite(bodySeconds)) return bodySeconds;
	const header = headerSeconds(response?.headers.get("retry-after") ?? null);
	return header ?? DEFAULT_RETRY_AFTER_SECONDS;
}

/** The managed callback/confirm projection; any other body stays untrusted. */
function reconnectProjection(body: unknown): ManagedReconnectProjection | undefined {
	const parsed = ManagedReconnectProjection.safeParse(body);
	return parsed.success ? parsed.data : undefined;
}

/** The account API of a running Kilo server, through its SDK. */
export function createKiloAccountClient(connection: ServerConnection): KiloAccountClient {
	const directory = connection.globalDirectory;
	const authorization = `Basic ${Buffer.from(`${connection.username}:${connection.password}`).toString("base64")}`;
	const endpoint = (path: string) => new URL(path, connection.baseUrl).toString();
	const client = createKiloClient({
		baseUrl: connection.baseUrl,
		headers: { Authorization: authorization },
		directory,
	});
	const options = { throwOnError: true } as const;

	return {
		async authStatus() {
			const { data } = await client.kilo.authStatus({ directory }, options);
			const managedWire = "uts" in data && data.uts !== undefined;
			const parsed = managedWire ? ManagedAccountState.safeParse(data.uts) : undefined;
			const managed = parsed?.success === true ? parsed.data : undefined;
			const legacyAccount =
				"legacyAccount" in data && typeof data.legacyAccount === "boolean"
					? data.legacyAccount
					: undefined;
			return {
				authenticated: data.authenticated === true,
				oauth: data.type === "oauth",
				managedWire,
				...(legacyAccount === undefined ? {} : { legacyAccount }),
				...(managed === undefined ? {} : { managed }),
			};
		},
		async profile() {
			try {
				const { data } = await client.kilo.profile({ directory }, options);
				return data as KiloProfile;
			} catch (error) {
				if (statusOf(error) === 401)
					throw new KiloUnauthorizedError(errorMessage(error, "Unauthorized"));
				throw error;
			}
		},
		async authorize(options) {
			if (options?.reconnect) {
				const response = await fetch(
					endpoint(
						`/provider/${KILO_PROVIDER}/oauth/authorize?directory=${encodeURIComponent(directory)}`,
					),
					{
						method: "POST",
						headers: { Authorization: authorization, "Content-Type": "application/json" },
						body: JSON.stringify({ method: DEVICE_METHOD, flow: "device", reconnect: true }),
						signal: AbortSignal.timeout(30_000),
					},
				);
				const body: unknown = await response.json().catch(() => undefined);
				if (!response.ok) {
					const reason = managedReason(body);
					if (reason === "rate_limited") {
						throw new ManagedRateLimited(retryAfterSeconds(body, response));
					}
					if (reason === "sign_in_in_progress") throw new ManagedSignInInProgress();
					throw new Error(`Kilo did not start the reconnect (HTTP ${response.status}).`);
				}
				const data = typeof body === "object" && body !== null ? body : undefined;
				if (data === undefined) {
					throw new Error("Kilo did not start the reconnect.");
				}
				const url = wireField(data, "url");
				const instructions = wireField(data, "instructions");
				const attemptID = wireField(data, "attemptID");
				if (typeof url !== "string") throw new Error("Kilo did not start the reconnect.");
				return {
					url,
					...(typeof instructions === "string" ? { instructions } : {}),
					...(typeof attemptID === "string" && attemptID !== "" ? { attemptID } : {}),
				};
			}
			const result = await client.provider.oauth.authorize(
				{
					providerID: KILO_PROVIDER,
					method: DEVICE_METHOD,
					directory,
					...(options?.reconnect ? { flow: "device" as const, reconnect: true } : {}),
				},
				{ throwOnError: false },
			);
			if (!result.data) {
				const reason = managedReason(result.error);
				if (reason === "rate_limited") {
					throw new ManagedRateLimited(retryAfterSeconds(result.error, result.response));
				}
				if (reason === "sign_in_in_progress") throw new ManagedSignInInProgress();
				throw result.error ?? new Error("Sign-in failed");
			}
			const data = result.data;
			const attemptID = "attemptID" in data ? data.attemptID : undefined;
			return {
				url: data.url,
				instructions: data.instructions,
				...(typeof attemptID === "string" && attemptID !== "" ? { attemptID } : {}),
			};
		},
		async callback(signal, attemptID) {
			if (attemptID === undefined) {
				await client.provider.oauth.callback(
					{ providerID: KILO_PROVIDER, method: DEVICE_METHOD, directory },
					{ ...options, signal },
				);
				return undefined;
			}
			// A managed attempt echoes its id in the callback body; the generated SDK body
			// has no room for it, so this one request goes over the same loopback channel.
			const response = await fetch(
				endpoint(
					`/provider/${KILO_PROVIDER}/oauth/callback?directory=${encodeURIComponent(directory)}`,
				),
				{
					method: "POST",
					headers: { Authorization: authorization, "Content-Type": "application/json" },
					body: JSON.stringify({ method: DEVICE_METHOD, attemptID }),
					signal,
				},
			);
			const body: unknown = await response.json().catch(() => undefined);
			if (!response.ok) {
				const reason = managedReason(body);
				if (reason === "account_mismatch") throw new ManagedAccountMismatch();
				if (
					reason === "expired" ||
					reason === "cancelled" ||
					reason === "invalid_request" ||
					reason === "denied"
				) {
					throw new ManagedAttemptEnded(reason);
				}
				throw new Error(`Kilo did not complete the sign-in (HTTP ${response.status}).`);
			}
			if (body === true) return undefined;
			const projection = reconnectProjection(body);
			if (projection === undefined) throw new Error("Kilo did not return a sign-in result.");
			return projection;
		},
		async confirm(attemptID) {
			const response = await fetch(
				endpoint(
					`/provider/${KILO_PROVIDER}/oauth/confirm?directory=${encodeURIComponent(directory)}`,
				),
				{
					method: "POST",
					headers: { Authorization: authorization, "Content-Type": "application/json" },
					body: JSON.stringify({ attemptID }),
					signal: AbortSignal.timeout(30_000),
				},
			);
			const body: unknown = await response.json().catch(() => undefined);
			if (!response.ok) {
				if (managedReason(body) === "account_mismatch") throw new ManagedAccountMismatch();
				if (managedReason(body) === "account_busy") {
					throw new Error("Kilo could not confirm this account. Try again.");
				}
				throw new Error(`Kilo did not confirm the sign-in (HTTP ${response.status}).`);
			}
			const projection = reconnectProjection(body);
			if (projection === undefined) throw new Error("Kilo did not confirm the sign-in.");
			return projection;
		},
		async cancel(attemptID) {
			const url = new URL(endpoint(`/provider/${KILO_PROVIDER}/oauth`));
			url.searchParams.set("attemptID", attemptID);
			const response = await fetch(url, {
				method: "DELETE",
				headers: { Authorization: authorization },
				signal: AbortSignal.timeout(10_000),
			});
			if (!response.ok) {
				if (response.status === 409) {
					const body: unknown = await response.json().catch(() => undefined);
					if (wireField(body, "error") === "invalid_request") return;
				}
				throw new Error(`Kilo did not cancel the sign-in (HTTP ${response.status}).`);
			}
		},
		async signOut() {
			const result = await client.auth.remove(
				{ providerID: KILO_PROVIDER },
				{ throwOnError: false },
			);
			if (result.response?.ok) return;
			const reason = managedReason(result.error);
			if (typeof reason === "string") throw new ManagedSignOutFailed(reason);
			throw result.error ?? new Error("Kilo did not sign out.");
		},
		async setOrganization(organizationId) {
			await client.kilo.organization.set({ organizationId, directory }, options);
		},
		async dispose() {
			await client.global.dispose();
		},
	};
}
