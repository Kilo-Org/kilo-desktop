import { createKiloClient } from "@kilocode/sdk/v2/client";

import type { KiloProfile, ServerConnection } from "../../contracts";
import type { KiloAccountClient } from "./account-service";

const KILO_PROVIDER = "kilo";
/** Kilo's device sign-in method for its own provider. */
const DEVICE_METHOD = 0;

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
			return { authenticated: data.authenticated === true };
		},
		async profile() {
			const { data } = await client.kilo.profile({ directory }, options);
			return data as KiloProfile;
		},
		async authorize() {
			const { data } = await client.provider.oauth.authorize(
				{ providerID: KILO_PROVIDER, method: DEVICE_METHOD, directory },
				options,
			);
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
				return;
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
			if (!response.ok) {
				throw new Error(`Kilo did not complete the sign-in (HTTP ${response.status}).`);
			}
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
				throw new Error(`Kilo did not cancel the sign-in (HTTP ${response.status}).`);
			}
		},
		async signOut() {
			await client.auth.remove({ providerID: KILO_PROVIDER }, options);
		},
		async setOrganization(organizationId) {
			await client.kilo.organization.set({ organizationId, directory }, options);
		},
		async dispose() {
			await client.global.dispose();
		},
	};
}
