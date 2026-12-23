import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";

import { KernelError, KernelOs, type PluginSdk } from "@kilo-desktop/kernel";
import {
	prepareAuthorizationCodeRequest,
	startAuthorization,
	validateAuthorizationResponseIssuer,
	type AuthorizationServerMetadata,
} from "@modelcontextprotocol/client";

export async function authorizationCode(
	sdk: PluginSdk,
	redirect: URL,
	initialize: (redirectUri: string) => Promise<{
		metadata: AuthorizationServerMetadata;
		clientId: string;
		scope: string;
		resource?: string;
	}>,
	signal: AbortSignal,
) {
	const os = sdk.domainObjects.get(KernelOs);
	if (!os) throw new KernelError("UNAVAILABLE", "The system browser is unavailable.");
	const state = randomBytes(32).toString("base64url");
	const server = createServer();
	const close = () => {
		server.close();
		server.closeAllConnections();
	};
	signal.addEventListener("abort", close, { once: true });
	try {
		server.listen({ port: Number(redirect.port), host: "127.0.0.1", signal });
		await once(server, "listening", { signal });
		const address = server.address();
		if (!address || typeof address === "string") throw new Error();
		redirect.port = String(address.port);
		const { metadata, clientId, scope, resource } = await initialize(redirect.href);
		const { authorizationUrl, codeVerifier } = await startAuthorization(metadata.issuer, {
			metadata,
			clientInformation: { client_id: clientId },
			state,
			scope,
			redirectUrl: redirect,
			...(resource && { resource }),
		});
		signal.throwIfAborted();
		server.on("request", (req, res) => {
			const [path, query] = (req.url ?? "").split("?", 2);
			const params = new URLSearchParams(query);
			res.setHeader("Cache-Control", "no-store");
			res.setHeader("Referrer-Policy", "no-referrer");
			res.setHeader("Content-Type", "text/plain; charset=utf-8");
			if (
				req.method !== "GET" ||
				req.headers.host !== redirect.host ||
				path !== redirect.pathname ||
				params.getAll("state").length !== 1 ||
				params.get("state") !== state
			) {
				res.writeHead(400).end("Invalid callback.");
				return;
			}
			res.end("Return to Kilo Desktop to continue.", () => server.emit("callback", params));
		});
		const [[params]] = await Promise.all([
			once(server, "callback", { signal }) as Promise<[URLSearchParams]>,
			os.methods
				.openExternal({ url: authorizationUrl.href })
				.catch(() => false)
				.then((opened) => {
					if (!opened) throw new KernelError("UNAVAILABLE", "Could not open the system browser.");
				}),
		]);
		const code = params.get("code");
		if (
			!code ||
			params.getAll("code").length !== 1 ||
			params.has("error") ||
			params.getAll("iss").length > 1
		) {
			throw new KernelError("PERMISSION_DENIED", "Authorization was not approved.");
		}
		validateAuthorizationResponseIssuer({
			iss: params.get("iss") ?? undefined,
			expectedIssuer: metadata.issuer,
			issParameterSupported: metadata.authorization_response_iss_parameter_supported === true,
		});
		const body = prepareAuthorizationCodeRequest(code, codeVerifier, redirect);
		return { clientId, body };
	} finally {
		signal.removeEventListener("abort", close);
		close();
	}
}
