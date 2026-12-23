import type { CustomAiProviderApiFormat } from "../../contracts";

/** How kilo.core itself asks a custom AI provider's server something, as Kilo's chats would. */

export interface CustomServer {
	/** The provider's base URL, usually ending in `/v1`. */
	readonly baseUrl: string;
	readonly apiFormat?: CustomAiProviderApiFormat | undefined;
	readonly apiKey?: string | undefined;
	/** The provider's custom headers; values may use `{env:NAME}`. */
	readonly headers?: Readonly<Record<string, string>> | undefined;
}

export interface ServerRequestOptions {
	readonly fetch: typeof globalThis.fetch;
	readonly env?: NodeJS.ProcessEnv | undefined;
	readonly timeoutMs?: number;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
	return !!value && typeof value === "object" && !Array.isArray(value);
}

/** The base URL without query or trailing slashes; undefined when it isn't http(s). */
export function serverBase(baseUrl: string): string | undefined {
	if (!URL.canParse(baseUrl)) return undefined;
	const url = new URL(baseUrl);
	if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
	return url.origin + url.pathname.replace(/\/+$/, "");
}

/** The value with its `{env:NAME}`s filled in; undefined when one isn't set. */
function withEnv(value: string, env: NodeJS.ProcessEnv): string | undefined {
	let complete = true;
	const filled = value.replace(/\{env:([^}]+)\}/g, (_, name: string) => {
		const found = env[name.trim()];
		if (!found) complete = false;
		return found ?? "";
	});
	return complete ? filled : undefined;
}

function requestHeaders(server: CustomServer, env: NodeJS.ProcessEnv): Headers {
	const headers = new Headers({ Accept: "application/json" });
	const anthropic = server.apiFormat === "anthropic-messages";
	if (anthropic) headers.set("anthropic-version", "2023-06-01");
	if (server.apiKey) {
		if (anthropic) headers.set("x-api-key", server.apiKey);
		else headers.set("Authorization", `Bearer ${server.apiKey}`);
	}
	for (const [name, value] of Object.entries(server.headers ?? {})) {
		const filled = withEnv(value, env);
		if (filled !== undefined) headers.set(name, filled);
	}
	return headers;
}

export interface ServerAnswer {
	readonly ok: boolean;
	readonly status: number;
	/** The JSON answered; undefined when refused, too large or not JSON. */
	readonly body: unknown;
}

/** Far above real answers: a hosted provider's list of hundreds of models is about 1 MB. */
const MAX_BODY_BYTES = 10 * 1_024 * 1_024;

/** Sends a GET with the provider's key and headers. Throws when no answer comes. */
export async function requestServer(
	url: string,
	server: CustomServer,
	{ fetch, env = process.env, timeoutMs = 3_000 }: ServerRequestOptions,
): Promise<ServerAnswer> {
	const response = await fetch(url, {
		headers: requestHeaders(server, env),
		// The key and headers are for this server, not wherever it points.
		redirect: "error",
		signal: AbortSignal.timeout(timeoutMs),
	});
	const { ok, status } = response;
	if (ok) return { ok, status, body: await readJson(response).catch(() => undefined) };
	// An unread body holds its connection until it is garbage collected.
	void response.body?.cancel().catch(() => undefined);
	return { ok, status, body: undefined };
}

async function readJson(response: Response): Promise<unknown> {
	const reader = response.body?.getReader();
	if (!reader) return undefined;
	const decoder = new TextDecoder();
	let text = "";
	let size = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) return JSON.parse(text + decoder.decode());
		size += value.byteLength;
		if (size > MAX_BODY_BYTES) {
			await reader.cancel();
			return undefined;
		}
		text += decoder.decode(value, { stream: true });
	}
}
