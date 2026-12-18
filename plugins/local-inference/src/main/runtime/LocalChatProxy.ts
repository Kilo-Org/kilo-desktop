import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";

import {
	hasLlamaFlagOverride,
	type LocalModelSettings,
} from "../../shared/settings/model-settings";
import { LOOPBACK_HOST } from "../../shared/settings/server-settings";
import {
	extractInstructionBlocks,
	localInstructionsBudget,
	localSystemContent,
} from "./instruction-blocks";
import { isChatTemplateError, needsStrictHistory, strictChatHistory } from "./strict-chat-history";

const MAX_REQUEST_BYTES = 16 * 1024 * 1024;
/**
 * Replaces Kilo's instructions when a model's "Coding tools and instructions"
 * is off: the request also loses its tools, so the model is told it has none
 * rather than left to claim work it cannot do. Its refusal is one short
 * sentence naming the action and its target ("I can't create the README.md
 * file."); the composer's "Chat only" badge already says how to turn tools on.
 */
const LOCAL_SYSTEM_PROMPT =
	'You are a helpful assistant running locally. You have no tools: you cannot read, create, edit, rename or delete files, or run commands or tests. Never claim you did. When a request needs one of those actions, begin your reply with one short sentence that names the action and its target, for example "I can\'t create the README.md file.", "I can\'t edit src/app.ts." or "I can\'t run the tests." Do not explain why or how the user could do it. After that sentence, help as far as you can without tools, for example by showing the file\'s content in a code block.';
const STRIPPED_REQUEST_HEADERS = new Set([
	"connection",
	"content-length",
	"host",
	"keep-alive",
	"proxy-authenticate",
	"proxy-authorization",
	"te",
	"trailer",
	"transfer-encoding",
	"upgrade",
]);
const STRIPPED_RESPONSE_HEADERS = new Set([
	"connection",
	"content-encoding",
	"content-length",
	"transfer-encoding",
]);
const CORS_HEADERS = {
	"Access-Control-Allow-Origin": "*",
	"Access-Control-Allow-Headers": "Authorization, Content-Type",
	"Access-Control-Allow-Methods": "GET, POST, OPTIONS",
} as const;

interface ProxyLogger {
	info(message: string): void;
	warn(message: string): void;
	error(message: string): void;
}

export interface LocalChatProxyOptions {
	readonly apiKey: string;
	readonly allocatePort: () => Promise<number>;
	readonly fetch: (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
	readonly logger: ProxyLogger;
	readonly prepareModel?: (modelId: string) => Promise<void>;
	readonly getSamplingSettings?: (
		modelId: string,
	) =>
		| Pick<
				LocalModelSettings,
				| "temperature"
				| "topP"
				| "topK"
				| "minP"
				| "repeatPenalty"
				| "presencePenalty"
				| "maxResponseTokens"
				| "llamaFlags"
		  >
		| undefined;
	readonly getIncludeKiloContext?: (modelId: string) => boolean | undefined;
	/** The model's context in tokens, as it is launched; sizes the instructions a compact prompt keeps. */
	readonly getContextLength?: (modelId: string) => Promise<number | undefined> | number | undefined;
}

export interface LocalChatProxyConnection {
	readonly baseUrl: string;
	readonly port: number;
}

/**
 * Owns the OpenAI-compatible boundary between Kilo, curl, and llama.cpp.
 * Listens on loopback by default; LAN serving rebinds this proxy only and
 * leaves the router on 127.0.0.1. Requests keep Kilo's full prompt and tools
 * by default; a model whose "Coding tools and instructions" is explicitly off
 * gets a compact chat-only system prompt with tools stripped, for faster
 * replies. The compact prompt still keeps the workspace's instruction files
 * (AGENTS.md, Kilo's `Instructions from:` blocks) after it, within a quarter
 * of the model's context (`localInstructionsBudget`), because they are the
 * person's own rules for the project. When a model's chat template rejects
 * the request (Gemma's only takes alternating user/assistant turns, so tool
 * turns left by another model break it), the proxy retries with the history
 * as plain text, then without tools, before returning the error. Non-chat
 * OpenAI-compatible routes pass through unchanged. Chat
 * completions load the requested GGUF first so curl and other clients work
 * while models are still cold (`--no-models-autoload`).
 */
export class LocalChatProxy {
	readonly #options: LocalChatProxyOptions;
	#server: Server | undefined;
	#connection: LocalChatProxyConnection | undefined;
	#upstream: string | undefined;
	#start: Promise<LocalChatProxyConnection> | undefined;
	#preferredPort: number | undefined;
	#preferredHost = LOOPBACK_HOST;
	#cors = false;
	#generation = 0;

	constructor(options: LocalChatProxyOptions) {
		this.#options = options;
	}

	get port(): number | undefined {
		return this.#connection?.port;
	}

	ensureListening(port?: number, host = LOOPBACK_HOST): Promise<LocalChatProxyConnection> {
		if (this.#connection && this.#preferredPort === port && this.#preferredHost === host) {
			return Promise.resolve(this.#connection);
		}
		if (this.#start && this.#preferredPort === port && this.#preferredHost === host) {
			return this.#start;
		}
		const reusePort = port ?? this.#connection?.port;
		if (this.#connection || this.#start) this.#unbind();
		this.#preferredPort = port;
		this.#preferredHost = host;
		this.#cors = host !== LOOPBACK_HOST;
		const start = this.#startServer(this.#generation, reusePort, host);
		this.#start = start;
		return start.finally(() => {
			if (this.#start === start) this.#start = undefined;
		});
	}

	ensureRunning(
		upstream: string,
		port?: number,
		host = LOOPBACK_HOST,
	): Promise<LocalChatProxyConnection> {
		this.#upstream = upstream;
		return this.ensureListening(port, host);
	}

	close(): void {
		this.#upstream = undefined;
		this.#unbind();
	}

	#unbind(): void {
		this.#generation += 1;
		this.#server?.close();
		this.#server?.closeAllConnections();
		this.#server = undefined;
		this.#connection = undefined;
		this.#start = undefined;
	}

	async #startServer(
		generation: number,
		preferredPort: number | undefined,
		host: string,
	): Promise<LocalChatProxyConnection> {
		const port = preferredPort ?? (await this.#options.allocatePort());
		const server = createServer((request, response) => {
			void this.#forward(request, response);
		});
		this.#server = server;
		try {
			await new Promise<void>((resolve, reject) => {
				server.once("error", reject);
				server.listen(port, host, () => {
					server.off("error", reject);
					resolve();
				});
			});
			if (generation !== this.#generation) {
				server.close();
				throw new Error("Local chat proxy startup was cancelled.");
			}
			const connection = { baseUrl: `http://${LOOPBACK_HOST}:${String(port)}`, port };
			this.#connection = connection;
			this.#options.logger.info(
				host === LOOPBACK_HOST
					? `Local chat proxy ready on ${connection.baseUrl}.`
					: `Local chat proxy ready on ${connection.baseUrl} (bound to ${host}:${String(port)}).`,
			);
			return connection;
		} catch (error) {
			server.close();
			if (this.#server === server) this.#server = undefined;
			throw listenError(error, preferredPort);
		}
	}

	async #forward(request: IncomingMessage, response: ServerResponse): Promise<void> {
		if (this.#cors) {
			applyCors(response);
			if (request.method === "OPTIONS") {
				response.writeHead(204);
				response.end();
				return;
			}
		}
		if (request.headers.authorization !== `Bearer ${this.#options.apiKey}`) {
			sendJsonError(response, 401, "Unauthorized");
			return;
		}
		const upstream = this.#upstream;
		if (!upstream) {
			sendJsonError(response, 503, "Local inference is not ready.");
			return;
		}
		const abort = new AbortController();
		const cancelUpstream = () => abort.abort();
		response.once("close", cancelUpstream);
		try {
			const target = request.url ?? "/";
			if (!target.startsWith("/") || target.startsWith("//") || target.includes("\\")) {
				sendJsonError(response, 400, "Invalid request target.");
				return;
			}
			const base = new URL(upstream);
			const requestUrl = new URL(target, base);
			if (requestUrl.origin !== base.origin) {
				sendJsonError(response, 400, "Invalid request target.");
				return;
			}
			const body = await readBody(request);
			const headers = new Headers();
			for (const [name, value] of Object.entries(request.headers)) {
				if (STRIPPED_REQUEST_HEADERS.has(name) || value === undefined) continue;
				headers.set(name, Array.isArray(value) ? value.join(", ") : value);
			}
			const isChat = requestUrl.pathname === "/v1/chat/completions" && body.length > 0;
			const modelId = isChat ? chatModelId(body) : undefined;
			if (modelId && this.#options.prepareModel) {
				await this.#options.prepareModel(modelId);
			}
			const includeKiloContext = modelId
				? this.#options.getIncludeKiloContext?.(modelId) !== false
				: true;
			const forwardedBody = isChat
				? compactChatBody(body, {
						...(modelId ? this.#options.getSamplingSettings?.(modelId) : undefined),
						includeKiloContext,
						// Only a compact prompt keeps instructions within a budget.
						instructionsBudget: includeKiloContext
							? 0
							: localInstructionsBudget(await this.#contextLength(modelId)),
					})
				: body;
			const send = (attempt: Buffer) =>
				this.#options.fetch(requestUrl, {
					method: request.method ?? "GET",
					headers,
					signal: abort.signal,
					...(attempt.length > 0 ? { body: attempt.toString("utf8") } : {}),
				});
			let upstreamResponse = await send(forwardedBody);
			// A model whose chat template can't render the history (tool turns
			// from another model, say) gets simpler requests before failing. They
			// are built only after a template error, so a successful response is
			// never held up, or lost, by rewriting the history.
			let fallbacks: Buffer[] | undefined;
			while (isChat && !upstreamResponse.ok) {
				const errorText = await upstreamResponse.text();
				const fallback = isChatTemplateError(errorText)
					? (fallbacks ??= strictTemplateFallbacks(forwardedBody)).shift()
					: undefined;
				if (!fallback) {
					upstreamResponse = new Response(errorText, {
						status: upstreamResponse.status,
						statusText: upstreamResponse.statusText,
						headers: upstreamResponse.headers,
					});
					break;
				}
				this.#options.logger.warn(
					`Local model ${modelId ?? "(unknown)"} could not render the chat with its template; retrying with a simpler chat history.`,
				);
				upstreamResponse = await send(fallback);
			}
			response.statusCode = upstreamResponse.status;
			for (const [name, value] of upstreamResponse.headers) {
				if (!STRIPPED_RESPONSE_HEADERS.has(name.toLowerCase())) {
					response.setHeader(name, value);
				}
			}
			if (!upstreamResponse.body) {
				response.end();
				return;
			}
			const reader = upstreamResponse.body.getReader();
			while (true) {
				const chunk = await reader.read();
				if (chunk.done) break;
				if (!response.write(chunk.value)) {
					await new Promise<void>((resolve) => response.once("drain", resolve));
				}
			}
			response.end();
		} catch (error) {
			if (abort.signal.aborted) return;
			this.#options.logger.error(
				`Local chat proxy request failed: ${error instanceof Error ? error.message : String(error)}`,
			);
			if (!response.headersSent) {
				sendJsonError(
					response,
					502,
					error instanceof Error ? error.message : "Local chat proxy request failed.",
				);
			} else {
				response.end();
			}
		} finally {
			response.off("close", cancelUpstream);
		}
	}

	/**
	 * The model's context, which only sizes the instructions a compact prompt
	 * keeps: a lookup that fails is logged and treated as unknown
	 * (`localInstructionsBudget` then assumes a small context), not as a
	 * failed request.
	 */
	async #contextLength(modelId: string | undefined): Promise<number | undefined> {
		if (!modelId || !this.#options.getContextLength) return undefined;
		try {
			return await this.#options.getContextLength(modelId);
		} catch (error) {
			this.#options.logger.warn(
				`Could not read the context of local model ${modelId}; sizing its instructions for a small context: ${error instanceof Error ? error.message : String(error)}`,
			);
			return undefined;
		}
	}
}

function listenError(error: unknown, port?: number): Error {
	if (
		port !== undefined &&
		error &&
		typeof error === "object" &&
		"code" in error &&
		error.code === "EADDRINUSE"
	) {
		return new Error(`Port ${String(port)} is already in use.`);
	}
	return error instanceof Error ? error : new Error(String(error));
}

function sendJsonError(response: ServerResponse, status: number, message: string): void {
	response.statusCode = status;
	response.setHeader("Content-Type", "application/json");
	response.end(JSON.stringify({ error: { message } }));
}

function applyCors(response: ServerResponse): void {
	for (const [name, value] of Object.entries(CORS_HEADERS)) {
		response.setHeader(name, value);
	}
}

function chatModelId(body: Buffer): string | undefined {
	try {
		const payload: unknown = JSON.parse(body.toString("utf8"));
		if (!payload || typeof payload !== "object" || Array.isArray(payload)) return undefined;
		const model = (payload as { model?: unknown }).model;
		return typeof model === "string" && model.length > 0 ? model : undefined;
	} catch {
		return undefined;
	}
}

async function readBody(request: IncomingMessage): Promise<Buffer> {
	const chunks: Buffer[] = [];
	let size = 0;
	for await (const chunk of request) {
		const buffer = Buffer.from(chunk);
		size += buffer.length;
		if (size > MAX_REQUEST_BYTES) throw new Error("Local chat request is too large.");
		chunks.push(buffer);
	}
	return Buffer.concat(chunks);
}

/**
 * Requests to try, in order, after a chat template error: the history as
 * plain alternating turns (tools kept), then that history without tools.
 */
function strictTemplateFallbacks(body: Buffer): Buffer[] {
	const payload: unknown = JSON.parse(body.toString("utf8"));
	if (!payload || typeof payload !== "object" || Array.isArray(payload)) return [];
	const record = payload as Record<string, unknown>;
	if (!Array.isArray(record.messages)) return [];
	const strict: Record<string, unknown> = {
		...record,
		messages: strictChatHistory(record.messages),
	};
	const { tools, tool_choice: _choice, parallel_tool_calls: _parallel, ...withoutTools } = strict;
	return [
		...(needsStrictHistory(record.messages) ? [strict] : []),
		...(tools !== undefined ? [withoutTools] : []),
	].map((attempt) => Buffer.from(JSON.stringify(attempt)));
}

/** `developer` is the newer OpenAI name for `system`; both give way to the local prompt. */
const INSTRUCTION_ROLES = new Set<unknown>(["system", "developer"]);

function withoutSystemMessages(messages: unknown): Record<string, unknown>[] {
	if (!Array.isArray(messages)) return [];
	return messages.filter(
		(message): message is Record<string, unknown> =>
			!!message &&
			typeof message === "object" &&
			!INSTRUCTION_ROLES.has((message as { role?: unknown }).role),
	);
}

function compactChatBody(
	body: Buffer,
	overlays: {
		temperature?: number | undefined;
		topP?: number | undefined;
		topK?: number | undefined;
		minP?: number | undefined;
		repeatPenalty?: number | undefined;
		presencePenalty?: number | undefined;
		maxResponseTokens?: number | undefined;
		llamaFlags?: Record<string, string> | undefined;
		includeKiloContext?: boolean;
		instructionsBudget: number;
	},
): Buffer {
	const payload: unknown = JSON.parse(body.toString("utf8"));
	if (!payload || typeof payload !== "object" || Array.isArray(payload)) return body;
	const record = payload as Record<string, unknown>;
	const turns = withoutSystemMessages(record.messages);
	const compact: Record<string, unknown> = overlays.includeKiloContext
		? { ...record }
		: {
				...record,
				// Without tools, earlier tool turns are only text to the model; as
				// text they also suit templates that reject tool roles.
				messages: [
					{
						role: "system",
						content: localSystemContent(
							LOCAL_SYSTEM_PROMPT,
							extractInstructionBlocks(record.messages),
							overlays.instructionsBudget,
						),
					},
					...(needsStrictHistory(turns) ? strictChatHistory(turns) : turns),
				],
			};
	if (hasLlamaFlagOverride(overlays, "temperature")) delete compact.temperature;
	else if (overlays.temperature !== undefined) compact.temperature = overlays.temperature;
	if (hasLlamaFlagOverride(overlays, "topP")) delete compact.top_p;
	else if (overlays.topP !== undefined) compact.top_p = overlays.topP;
	if (hasLlamaFlagOverride(overlays, "topK")) delete compact.top_k;
	else if (overlays.topK !== undefined) compact.top_k = overlays.topK;
	if (hasLlamaFlagOverride(overlays, "minP")) delete compact.min_p;
	else if (overlays.minP !== undefined) compact.min_p = overlays.minP;
	if (hasLlamaFlagOverride(overlays, "repeatPenalty")) delete compact.repeat_penalty;
	else if (overlays.repeatPenalty !== undefined) compact.repeat_penalty = overlays.repeatPenalty;
	if (hasLlamaFlagOverride(overlays, "presencePenalty")) delete compact.presence_penalty;
	else if (overlays.presencePenalty !== undefined)
		compact.presence_penalty = overlays.presencePenalty;
	if (hasLlamaFlagOverride(overlays, "maxResponseTokens")) {
		delete compact.max_tokens;
		delete compact.max_completion_tokens;
		delete compact.max_output_tokens;
	} else if (overlays.maxResponseTokens !== undefined) {
		compact.max_tokens = overlays.maxResponseTokens;
		delete compact.max_completion_tokens;
		delete compact.max_output_tokens;
	}
	if (!overlays.includeKiloContext) {
		delete compact.tools;
		delete compact.tool_choice;
		delete compact.parallel_tool_calls;
	}
	return Buffer.from(JSON.stringify(compact));
}
