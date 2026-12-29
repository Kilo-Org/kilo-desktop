import { createKiloClient } from "@kilocode/sdk/v2/client";

import { profileSchema, type ServerConnection } from "../../contracts";
import { KiloUnauthorizedError, type KiloAccountClient } from "./account-service";
import {
	ACCOUNT_FAILURE_MESSAGES,
	DEFAULT_RETRY_AFTER_SECONDS,
	ManagedAccountMismatch,
	ManagedAccountState,
	ManagedAttemptEnded,
	ManagedAuthorizeFailed,
	ManagedInvalidAuthorizeResponse,
	ManagedInvalidOrganizationStartResponse,
	ManagedOrganizationError,
	ManagedOrganizationStartResponse,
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

const KILO_PROVIDER = "kilo";
/** Kilo's device sign-in method for its own provider. */
const DEVICE_METHOD = 0;

function wireField(body: unknown, key: string): unknown {
	if (typeof body !== "object" || body === null) return undefined;
	return Reflect.has(body, key) ? Reflect.get(body, key) : undefined;
}

function wireMessage(body: unknown): string | undefined {
	const root = wireField(body, "message");
	if (typeof root === "string" && root.trim() !== "") return root.trim();
	const nested = wireField(wireField(body, "data"), "message");
	return typeof nested === "string" && nested.trim() !== "" ? nested.trim() : undefined;
}

function managedReason(body: unknown): string | undefined {
	const rootReason = wireField(body, "reason");
	if (typeof rootReason === "string") return rootReason;
	const root = wireField(body, "error");
	if (typeof root === "string") return root;
	const data = wireField(body, "data");
	const nested = wireField(data, "reason");
	if (typeof nested === "string") return nested;
	const nestedError = wireField(data, "error");
	return typeof nestedError === "string" ? nestedError : undefined;
}

const ORG_ERROR_MESSAGES: Readonly<Record<string, string>> = {
	account_busy: "Another Kilo account operation is in progress. Try again in a moment.",
	browser_unavailable: "Could not open a browser to approve the organization change. Try again.",
	not_available_in_this_mode: "Organization switching is not available in this session mode.",
	organization_access_blocked: "Access to the selected Kilo organization is blocked.",
	organization_locked: "This account is restricted to its required organization.",
	locked_elsewhere: "This account is restricted to an organization not available here.",
	lock_conflict: "Multiple organizations restrict this account. Contact an administrator.",
	locked_organization_access_blocked: "Access to the required Kilo organization is blocked.",
	personal_account_disabled: "Personal account access is disabled for this account.",
	organization_unknown: "The selected organization is no longer available.",
	policy_update_required: "Update Kilo Desktop to use this organization’s permission policy.",
	policy_unavailable: "Could not verify the selected organization’s policy. Try again.",
	policy_invalid: "The organization permission policy could not be validated.",
	store_unavailable: "Could not update the local Kilo account store. Try again.",
	unavailable: "Kilo account service is temporarily unavailable. Try again shortly.",
};

function organizationFailureError(response: Response, body: unknown, fallback: string): Error {
	if (response.status === 401) {
		return new KiloUnauthorizedError(wireMessage(body) ?? "Your Kilo sign-in is inactive.");
	}
	const reason = managedReason(body);
	if (reason === "rate_limited") {
		return new ManagedRateLimited(retryAfterSeconds(body, response));
	}
	if (reason === "account_mismatch") {
		return new ManagedAccountMismatch();
	}
	if (
		reason === "expired" ||
		reason === "cancelled" ||
		reason === "invalid_request" ||
		reason === "denied"
	) {
		return new ManagedAttemptEnded(reason);
	}
	const message =
		wireMessage(body) ??
		(reason !== undefined && Object.hasOwn(ORG_ERROR_MESSAGES, reason)
			? ORG_ERROR_MESSAGES[reason]
			: undefined) ??
		`${fallback} (HTTP ${response.status}).`;
	return new ManagedOrganizationError(reason, message);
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

function readJsonBody(response: Response): Promise<unknown> {
	return response.json().catch(() => undefined);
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
			const response = await fetch(
				endpoint(`/kilo/profile?directory=${encodeURIComponent(directory)}&scope=policy`),
				{
					method: "GET",
					headers: { Authorization: authorization },
					signal: AbortSignal.timeout(30_000),
				},
			);
			if (response.status === 401) {
				const body = await readJsonBody(response);
				throw new KiloUnauthorizedError(wireMessage(body) ?? "Unauthorized");
			}
			if (!response.ok) {
				const body = await readJsonBody(response);
				throw new Error(
					wireMessage(body) ?? `Could not load your Kilo account (HTTP ${response.status}).`,
				);
			}
			const body = await readJsonBody(response);
			const parsed = profileSchema.safeParse(body);
			if (!parsed.success) throw new Error("Could not load your Kilo account");
			return parsed.data;
		},
		async authorize(options, signal) {
			const requestAuthorize = async (flow: "loopback" | "device") => {
				const response = await fetch(
					endpoint(
						`/provider/${KILO_PROVIDER}/oauth/authorize?directory=${encodeURIComponent(directory)}`,
					),
					{
						method: "POST",
						headers: { Authorization: authorization, "Content-Type": "application/json" },
						body: JSON.stringify({
							method: DEVICE_METHOD,
							flow,
							...(options?.reconnect ? { reconnect: true } : {}),
						}),
						signal: AbortSignal.timeout(30_000),
					},
				);
				if (!response.ok) {
					return { response, body: await readJsonBody(response) };
				}
				return { response, body: await readJsonBody(response) };
			};
			// Prefer local browser loopback OAuth so desktop users never verify device codes.
			// If the CLI cannot bind its local callback listener, fall back once to device flow
			// unless the caller already cancelled this sign-in attempt.
			let { response, body } = await requestAuthorize("loopback");
			if (!response.ok && !signal?.aborted) {
				const reason = managedReason(body);
				if (reason === "unavailable" || reason === "browser_unavailable") {
					({ response, body } = await requestAuthorize("device"));
				}
			}
			if (!response.ok) {
				const reason = managedReason(body);
				if (reason === "rate_limited") {
					throw new ManagedRateLimited(retryAfterSeconds(body, response));
				}
				if (reason === "sign_in_in_progress") throw new ManagedSignInInProgress();
				if (reason === "reconnect_required") throw new ManagedReconnectRequired();
				const message =
					(reason !== undefined && Object.hasOwn(ACCOUNT_FAILURE_MESSAGES, reason)
						? ACCOUNT_FAILURE_MESSAGES[reason]
						: undefined) ?? `Kilo did not start the sign-in (HTTP ${response.status}).`;
				throw new ManagedAuthorizeFailed(reason, message);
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
			if (!response.ok) {
				const body = await readJsonBody(response);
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
				if (reason !== undefined && Object.hasOwn(ACCOUNT_FAILURE_MESSAGES, reason)) {
					throw new ManagedAuthorizeFailed(reason, ACCOUNT_FAILURE_MESSAGES[reason]!);
				}
				throw new Error(`Kilo did not complete the sign-in (HTTP ${response.status}).`);
			}
			const body = await readJsonBody(response);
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
			if (!response.ok) {
				const body = await readJsonBody(response);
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
			const body = await readJsonBody(response);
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
				const body = await readJsonBody(response);
				if (wireField(body, "error") === "invalid_request") return;
			}
			throw new Error(`Kilo did not cancel the sign-in (HTTP ${response.status}).`);
		},
		async startOrganization(organizationId, signal) {
			const response = await fetch(
				endpoint(
					`/kilo/organization/start?directory=${encodeURIComponent(directory)}&scope=policy`,
				),
				{
					method: "POST",
					headers: { Authorization: authorization, "Content-Type": "application/json" },
					body: JSON.stringify({ organizationId, flow: "auto" }),
					signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
				},
			);
			if (!response.ok) {
				const body = await readJsonBody(response);
				throw organizationFailureError(response, body, "Could not switch Kilo organization");
			}
			const body = await readJsonBody(response);
			const parsed = ManagedOrganizationStartResponse.safeParse(body);
			if (!parsed.success) {
				const rawAttemptID = wireField(body, "attemptID");
				const attemptID =
					typeof rawAttemptID === "string" && rawAttemptID.length > 0 ? rawAttemptID : undefined;
				throw new ManagedInvalidOrganizationStartResponse(attemptID);
			}
			const data = parsed.data;
			if (data.status === "completed") return data;
			if (data.kind === "device") {
				const openTarget = data.completeUrl ?? data.url;
				if (!isWebUrl(openTarget)) {
					throw new ManagedInvalidOrganizationStartResponse(data.attemptID);
				}
				return {
					status: "pending",
					kind: "device",
					attemptID: data.attemptID,
					url: openTarget,
					code: data.code,
					expiresAt: data.expiresAt,
				};
			}
			if (!isWebUrl(data.url)) {
				throw new ManagedInvalidOrganizationStartResponse(data.attemptID);
			}
			return data;
		},
		async completeOrganization(attemptID, signal) {
			const response = await fetch(
				endpoint(
					`/kilo/organization/complete?directory=${encodeURIComponent(directory)}&scope=policy`,
				),
				{
					method: "POST",
					headers: { Authorization: authorization, "Content-Type": "application/json" },
					body: JSON.stringify({ attemptID }),
					signal,
				},
			);
			if (!response.ok) {
				const body = await readJsonBody(response);
				throw organizationFailureError(
					response,
					body,
					"Could not complete organization authorization",
				);
			}
			const body = await readJsonBody(response);
			if (body !== true) {
				throw new ManagedOrganizationError(
					undefined,
					"Could not confirm the organization switch.",
					true,
				);
			}
		},
		async cancelOrganization(attemptID) {
			const url = new URL(endpoint("/kilo/organization"));
			url.searchParams.set("directory", directory);
			url.searchParams.set("scope", "policy");
			if (attemptID !== undefined) url.searchParams.set("attemptID", attemptID);
			const response = await fetch(url, {
				method: "DELETE",
				headers: { Authorization: authorization },
				signal: AbortSignal.timeout(10_000),
			});
			if (response.ok) return;
			if (response.status === 404) return;
			if (response.status === 409) {
				const body: unknown = await response.json().catch(() => undefined);
				if (managedReason(body) === "invalid_request") return;
			}
			throw new Error(`Could not cancel organization authorization (HTTP ${response.status}).`);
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
