import { createKiloClient } from "@kilocode/sdk/v2/client";

import { profileSchema, type ServerConnection } from "../../contracts";
import { errorMessage, KiloUnauthorizedError, type KiloAccountClient } from "./account-service";
import {
	DEFAULT_RETRY_AFTER_SECONDS,
	ManagedAccountMismatch,
	ManagedAccountState,
	ManagedAttemptEnded,
	ManagedInvalidAuthorizeResponse,
	ManagedRateLimited,
	ManagedReconnectProjection,
	ManagedReconnectRequired,
	ManagedSignInInProgress,
	ManagedSignOutFailed,
} from "./managed-errors";

/** Only absolute HTTP(S) URLs can be handed to the host browser for device sign-in. */
function isWebUrl(value: string): boolean {
	try {
		const parsed = new URL(value);
		return parsed.protocol === "http:" || parsed.protocol === "https:";
	} catch {
		return false;
	}
}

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
			return {
				managed: ManagedAccountState.parse(wireField(data, "uts")),
				legacyAccount: wireField(data, "legacyAccount") === true,
			};
		},
		async profile() {
			try {
				const { data } = await client.kilo.profile({ directory }, options);
				const parsed = profileSchema.safeParse(data);
				if (!parsed.success) throw new Error("Could not load your Kilo account");
				return parsed.data;
			} catch (error) {
				if (statusOf(error) === 401)
					throw new KiloUnauthorizedError(errorMessage(error, "Unauthorized"));
				throw error;
			}
		},
		async authorize(options) {
			// The generated SDK predates the managed fields the CLI accepts and returns
			// (reconnect selector, attempt deadline), so authorize goes over loopback.
			const response = await fetch(
				endpoint(
					`/provider/${KILO_PROVIDER}/oauth/authorize?directory=${encodeURIComponent(directory)}`,
				),
				{
					method: "POST",
					headers: { Authorization: authorization, "Content-Type": "application/json" },
					body: JSON.stringify({
						method: DEVICE_METHOD,
						...(options?.reconnect ? { flow: "device", reconnect: true } : {}),
					}),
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
				if (reason === "reconnect_required") throw new ManagedReconnectRequired();
				throw new Error(`Kilo did not start the sign-in (HTTP ${response.status}).`);
			}
			const url = wireField(body, "url");
			const instructions = wireField(body, "instructions");
			const attemptID = wireField(body, "attemptID");
			const expiresAt = wireField(body, "expiresAt");
			if (typeof attemptID !== "string" || attemptID === "") {
				throw new Error("The Kilo CLI did not start a managed sign-in.");
			}
			if (typeof url !== "string" || !isWebUrl(url)) {
				throw new ManagedInvalidAuthorizeResponse(attemptID);
			}
			return {
				url,
				...(typeof instructions === "string" ? { instructions } : {}),
				attemptID,
				...(typeof expiresAt === "number" && Number.isFinite(expiresAt) ? { expiresAt } : {}),
			};
		},
		async callback(signal, attemptID) {
			// The callback body carries the attempt id; the generated SDK body has no
			// room for it, so this one request goes over the same loopback channel.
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
				if (reason === "account_busy") {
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
			if (response.ok) return;
			// The CLI restarted or already dropped this attempt: the id is dead, not stuck.
			if (response.status === 404) return;
			if (response.status === 409) {
				const body: unknown = await response.json().catch(() => undefined);
				if (wireField(body, "error") === "invalid_request") return;
			}
			throw new Error(`Kilo did not cancel the sign-in (HTTP ${response.status}).`);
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
		async dispose() {
			await client.global.dispose();
		},
	};
}
