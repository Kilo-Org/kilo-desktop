import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

import { logger } from "@anaconda/playwright-utils/custom-logger";

/** Set by global setup; the local chat-completions stub a test points its custom provider at. */
export const CHAT_COMPLETIONS_STUB_URL_ENV = "KILO_E2E_CHAT_COMPLETIONS_URL";
const COMPLETIONS_PATH = "/chat/completions";
/** Introspection route workers query over HTTP — the stub runs in the global-setup process, a separate process from every worker, so only HTTP (not an in-process method) crosses that boundary. Same pattern as the Kilo Gateway stub's catalog route, queried via `getRequest` in `chat-model-selector-page.ts`. */
export const CHAT_COMPLETIONS_STUB_INTROSPECTION_PATH = "/__e2e__/requests";
const DEFAULT_REPLY = "MOCK_REPLY_NO_MATCH";
/** Kilo's title agent opens its system prompt with this (case-insensitive). */
const TITLE_REQUEST_PATTERN = /title generator/i;
const REQUEST_LOG_LIMIT = 20;
/** Keeps marker counts accurate across a run without retaining every prompt string indefinitely. */
const PROMPT_COUNT_LOG_LIMIT = 2000;

/**
 * Minimal shape of the OpenAI-compatible body `@ai-sdk/openai-compatible`
 * sends — only the fields this stub reads. Confirmed against the packaged
 * Kilo CLI binary's bundled AI SDK message conversion: an image attachment
 * becomes `{ type: "image_url", image_url: { url } }` (no filename — images
 * never carry one on the wire); every other attachment type (pdf, text,
 * json, code) becomes `{ type: "file", file: { filename, file_data } }`,
 * where both `url` and `file_data` are `data:<mime>;base64,<...>` strings.
 */
type ChatCompletionsRequestBody = {
	/** Top-level model id the provider request asks for. */
	model?: string;
	stream?: boolean;
	messages?: ReadonlyArray<{
		role: string;
		content?:
			| string
			| ReadonlyArray<{
					type: string;
					text?: string;
					image_url?: { url?: string };
					file?: { filename?: string; file_data?: string };
			  }>;
	}>;
};

export type CapturedImagePart = { byteLength: number };
export type CapturedFilePart = {
	filename: string | undefined;
	byteLength: number;
	decodedText: string | undefined;
};

export type CapturedCompletionRequest = {
	promptText: string;
	/** The newest user message's text alone: the prompt the model is answering right now. */
	lastUserPromptText: string;
	/** The top-level `model` from the POST body, or null when absent. */
	requestedModel: string | null;
	/** Kilo asked for the chat's title, not a reply. */
	isTitleRequest: boolean;
	/** No tool result is in the conversation yet: the model has not acted. */
	isFirstTurn: boolean;
	images: CapturedImagePart[];
	files: CapturedFilePart[];
};

export type CapturedCompletionError = {
	promptText: string;
	lastUserPromptText: string;
	status: number;
	message: string;
	attempts: number;
};

export type ChatCompletionsStubError = {
	status: number;
	message: string;
};

export type ChatCompletionsStub = {
	url: string;
	close: () => Promise<void>;
};

/**
 * Local stand-in for a custom OpenAI-compatible provider's
 * `/chat/completions` endpoint, so chat-attachment e2e specs get a
 * deterministic assistant reply or marker-keyed error instead of depending on a real model call —
 * no provider API keys exist in CI (see `kilo-gateway-stub.ts` for the
 * equivalent pattern used for the Kilo Gateway catalog).
 *
 * Reply, title and error selection are keyed on the newest user message's
 * typed text (`lastUserPromptText`), so a follow-up resolves to its own reply
 * or error even though the request history still carries earlier markers. They never key
 * on attachment content: a user message is always sent as a plain `text` part
 * regardless of attachment wire shape, so matching on it is deterministic
 * across every fixture type. Content fidelity (did the right bytes/filename
 * actually arrive) is asserted separately by specs, which query captured
 * requests over HTTP via `${url}${CHAT_COMPLETIONS_STUB_INTROSPECTION_PATH}`
 * — this stub runs in the global-setup process, a different process from
 * every worker, so only HTTP crosses that boundary (see page object usage).
 *
 * `replies` is fixed for the life of the stub (one instance per Playwright
 * run, shared across parallel workers) rather than mutated per-test, since
 * concurrent workers mutating shared state would race; every spec instead
 * sends its own unique marker in the typed message.
 *
 * Kilo also asks the chat's model for its title after the first message
 * (its title agent, recognised by `TITLE_REQUEST_PATTERN` in the system
 * prompt): `titles` answers those by the same markers, so a spec can expect
 * a fixed session title. Title requests are not logged for introspection,
 * so a marker always finds the reply request.
 *
 * `approvals` lists markers whose first reply is a shell tool call, so the
 * chat waits on the user's approval.
 *
 * `holds` lists markers whose reply stream opens and never finishes, so a
 * spec can act on a chat while it is still working.
 *
 * `gates` lists markers whose reply waits before it is sent until a spec
 * releases it with `POST ${CHAT_COMPLETIONS_STUB_INTROSPECTION_PATH}?release=<marker>`.
 * Waiters are keyed by the request's own newest user message, so concurrent
 * runs that suffix the same marker release only their matching invocation.
 *
 * Streams a standard OpenAI SSE response (`stream: true` is the AI SDK's
 * default for this provider), matching the real wire format observed from
 * the packaged Kilo CLI's `@ai-sdk/openai-compatible` client.
 */
export async function startChatCompletionsStub(
	replies: Record<string, string>,
	titles: Record<string, string> = {},
	errors: Record<string, ChatCompletionsStubError> = {},
	holds: readonly string[] = [],
	approvals: readonly string[] = [],
	gates: readonly string[] = [],
): Promise<ChatCompletionsStub> {
	const requests: CapturedCompletionRequest[] = [];
	const waitingGates = new Map<string, Array<() => void>>();
	const releasedGates = new Set<string>();
	/**
	 * The newest user message text of recent non-title requests. `requests` is
	 * a bounded log shared by all workers, so marker counts for introspection
	 * must not be derived from it.
	 */
	const lastUserPromptTexts: string[] = [];
	const errorsByPrompt = new Map<string, CapturedCompletionError>();

	const server = createServer((request, response) => {
		handle(request, response, {
			getReply: (captured) =>
				resolveReply(captured.lastUserPromptText, captured.isTitleRequest ? titles : replies),
			getRequests: () => requests,
			getLastUserPromptTexts: () => lastUserPromptTexts,
			onRequest: (captured) => {
				if (captured.isTitleRequest) return;
				requests.push(captured);
				if (requests.length > REQUEST_LOG_LIMIT) requests.shift();
				lastUserPromptTexts.push(captured.lastUserPromptText);
				if (lastUserPromptTexts.length > PROMPT_COUNT_LOG_LIMIT) lastUserPromptTexts.shift();
			},
			getError: (captured) => {
				const error = resolveMatch(captured.lastUserPromptText, errors);
				if (!error || captured.isTitleRequest) return undefined;
				const previous = errorsByPrompt.get(captured.lastUserPromptText);
				if (previous) {
					previous.attempts += 1;
					return error;
				}
				const firstAttempt = {
					promptText: captured.promptText,
					lastUserPromptText: captured.lastUserPromptText,
					...error,
					attempts: 1,
				};
				errorsByPrompt.set(captured.lastUserPromptText, firstAttempt);
				return error;
			},
			getErrorHistory: () => [...errorsByPrompt.values()],
			needsApproval: (captured) =>
				!captured.isTitleRequest &&
				captured.isFirstTurn &&
				approvals.some((marker) => captured.promptText.includes(marker)),
			isHeld: (captured) =>
				!captured.isTitleRequest &&
				holds.some((marker) => captured.lastUserPromptText.includes(marker)),
			gateFor: (captured) =>
				!captured.isTitleRequest &&
				gates.some((marker) => captured.lastUserPromptText.includes(marker)),
			waitAtGate: (promptText, signal) =>
				new Promise<void>((resolve) => {
					if ([...releasedGates].some((marker) => promptText.includes(marker))) {
						resolve();
						return;
					}
					const waiters = waitingGates.get(promptText) ?? [];
					const release = () => {
						const current = waitingGates.get(promptText);
						if (current) {
							const remaining = current.filter((entry) => entry !== release);
							if (remaining.length > 0) waitingGates.set(promptText, remaining);
							else waitingGates.delete(promptText);
						}
						signal.removeEventListener("abort", release);
						resolve();
					};
					waiters.push(release);
					waitingGates.set(promptText, waiters);
					if (signal.aborted) release();
					else signal.addEventListener("abort", release, { once: true });
				}),
			releaseGate: (requested) => {
				releasedGates.add(requested);
				let released = 0;
				for (const [promptText, waiters] of [...waitingGates]) {
					if (!promptText.includes(requested)) continue;
					for (const release of [...waiters]) {
						release();
						released += 1;
					}
				}
				return released;
			},
		}).catch((error: unknown) => {
			logger.warn(
				`Chat completions stub failed ${request.method} ${request.url}: ${String(error)}`,
			);
			response.destroy();
		});
	});
	await listen(server);
	const { port } = server.address() as AddressInfo;
	const url = `http://127.0.0.1:${port}`;
	logger.info(`Chat completions stub listening at ${url}.`);

	return {
		url,
		close: () =>
			new Promise((resolve) => {
				server.closeAllConnections();
				server.close(() => resolve());
			}),
	};
}

function resolveReply(lastUserPromptText: string, replies: Record<string, string>): string {
	for (const [marker, reply] of Object.entries(replies)) {
		if (lastUserPromptText.includes(marker)) return reply;
	}
	return DEFAULT_REPLY;
}

function resolveMatch<T>(promptText: string, matches: Record<string, T>): T | undefined {
	for (const [marker, value] of Object.entries(matches)) {
		if (promptText.includes(marker)) return value;
	}
	return undefined;
}

async function handle(
	request: IncomingMessage,
	response: ServerResponse,
	options: {
		getReply: (captured: CapturedCompletionRequest) => string;
		getRequests: () => readonly CapturedCompletionRequest[];
		getLastUserPromptTexts: () => readonly string[];
		onRequest: (captured: CapturedCompletionRequest) => void;
		getError: (captured: CapturedCompletionRequest) => ChatCompletionsStubError | undefined;
		getErrorHistory: () => readonly CapturedCompletionError[];
		isHeld: (captured: CapturedCompletionRequest) => boolean;
		needsApproval: (captured: CapturedCompletionRequest) => boolean;
		gateFor: (captured: CapturedCompletionRequest) => boolean;
		waitAtGate: (promptText: string, signal: AbortSignal) => Promise<void>;
		releaseGate: (requested: string) => number;
	},
): Promise<void> {
	const url = new URL(request.url ?? "/", "http://stub");

	if (request.method === "POST" && url.pathname === CHAT_COMPLETIONS_STUB_INTROSPECTION_PATH) {
		const marker = url.searchParams.get("release");
		const released = marker ? options.releaseGate(marker) : 0;
		response.writeHead(200, { "content-type": "application/json" });
		response.end(JSON.stringify({ released }));
		return;
	}

	if (request.method === "GET" && url.pathname === CHAT_COMPLETIONS_STUB_INTROSPECTION_PATH) {
		serveIntrospection(
			response,
			url,
			options.getRequests(),
			options.getLastUserPromptTexts(),
			options.getErrorHistory(),
		);
		return;
	}

	if (request.method !== "POST" || !url.pathname.endsWith(COMPLETIONS_PATH)) {
		response.writeHead(404, { "content-type": "application/json" });
		response.end(JSON.stringify({ error: `unsupported route: ${request.method} ${url.pathname}` }));
		return;
	}

	const bodyText = (await readBody(request)).toString("utf8");
	const parsed = parseBody(bodyText);
	const captured = extractCaptured(parsed);
	options.onRequest(captured);

	const error = options.getError(captured);
	if (error) {
		response.writeHead(error.status, { "content-type": "application/json" });
		response.end(
			JSON.stringify({
				error: { message: error.message, type: "e2e_test_error", code: "e2e_test_error" },
			}),
		);
		return;
	}

	if (options.needsApproval(captured)) {
		writeToolCallReply(response, Boolean(parsed?.stream));
		return;
	}

	if (options.isHeld(captured)) {
		writeHeldReply(response);
		return;
	}

	if (options.gateFor(captured)) {
		const closed = new AbortController();
		response.once("close", () => closed.abort());
		await options.waitAtGate(captured.lastUserPromptText, closed.signal);
	}

	const reply = options.getReply(captured);
	if (parsed?.stream) {
		writeStreamedReply(response, reply);
	} else {
		writeNonStreamedReply(response, reply);
	}
}

/**
 * GET `?marker=<promptMarker>` returns how many captured requests had it in their
 * newest user message — counted over `lastUserPromptTexts`, since `requests`
 * is only a bounded log — the most recent matching request still in that log
 * (null if none arrived, or it was evicted), and any matching errors. POST
 * `?release=<marker>` releases the gate holding that marker's reply (companion
 * to the `gates` option).
 */
function serveIntrospection(
	response: ServerResponse,
	url: URL,
	requests: readonly CapturedCompletionRequest[],
	lastUserPromptTexts: readonly string[],
	errors: readonly CapturedCompletionError[],
): void {
	const marker = url.searchParams.get("marker");
	const matches = marker
		? requests.filter((captured) => captured.lastUserPromptText.includes(marker))
		: [];
	const matchingRequestCount = marker
		? lastUserPromptTexts.filter((text) => text.includes(marker)).length
		: 0;
	const matchingErrors = marker
		? errors.filter((captured) => captured.lastUserPromptText.includes(marker))
		: [];
	response.writeHead(200, { "content-type": "application/json" });
	response.end(
		JSON.stringify({
			request: matches.at(-1) ?? null,
			matchingRequestCount,
			errors: matchingErrors,
		}),
	);
}

function parseBody(bodyText: string): ChatCompletionsRequestBody | undefined {
	try {
		return JSON.parse(bodyText) as ChatCompletionsRequestBody;
	} catch {
		return undefined;
	}
}

function decodeDataUrl(dataUrl: string | undefined): Buffer | undefined {
	if (!dataUrl) return undefined;
	const commaIndex = dataUrl.indexOf(",");
	if (!dataUrl.startsWith("data:") || commaIndex === -1) return undefined;
	return Buffer.from(dataUrl.slice(commaIndex + 1), "base64");
}

/** Best-effort decode: only meaningful for text-ish attachments; binary content (image, non-text PDF bytes) decodes to a non-UTF8-safe string and is not asserted on. */
function decodeAsText(bytes: Buffer | undefined): string | undefined {
	if (!bytes) return undefined;
	return bytes.toString("utf8");
}

function extractCaptured(body: ChatCompletionsRequestBody | undefined): CapturedCompletionRequest {
	const promptChunks: string[] = [];
	const images: CapturedImagePart[] = [];
	const files: CapturedFilePart[] = [];
	const lastUserMessage = body?.messages?.findLast((message) => message.role === "user");
	const lastUserPromptText = lastUserMessage ? messageText(lastUserMessage.content).trim() : "";
	let isTitleRequest = false;
	let isFirstTurn = true;

	for (const message of body?.messages ?? []) {
		if (message.role === "tool") isFirstTurn = false;
		if (message.role === "system" && TITLE_REQUEST_PATTERN.test(messageText(message.content))) {
			isTitleRequest = true;
		}
		if (typeof message.content === "string") {
			promptChunks.push(message.content);
			continue;
		}
		for (const part of message.content ?? []) {
			if (part.type === "text" && part.text) {
				promptChunks.push(part.text);
			} else if (part.type === "image_url") {
				const bytes = decodeDataUrl(part.image_url?.url);
				images.push({ byteLength: bytes?.length ?? 0 });
			} else if (part.type === "file") {
				const bytes = decodeDataUrl(part.file?.file_data);
				files.push({
					filename: part.file?.filename,
					byteLength: bytes?.length ?? 0,
					decodedText: decodeAsText(bytes),
				});
			}
		}
	}

	return {
		promptText: promptChunks.join(" "),
		lastUserPromptText,
		requestedModel: typeof body?.model === "string" ? body.model : null,
		isTitleRequest,
		isFirstTurn,
		images,
		files,
	};
}

type MessageContent = NonNullable<ChatCompletionsRequestBody["messages"]>[number]["content"];

function messageText(content: MessageContent): string {
	if (typeof content === "string") return content;
	return (content ?? []).map((part) => part.text ?? "").join(" ");
}

function writeNonStreamedReply(response: ServerResponse, reply: string): void {
	response.writeHead(200, { "content-type": "application/json" });
	response.end(
		JSON.stringify({
			id: "chatcmpl-e2e-stub",
			object: "chat.completion",
			created: 0,
			model: "e2e-stub-model",
			choices: [
				{ index: 0, message: { role: "assistant", content: reply }, finish_reason: "stop" },
			],
			usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
		}),
	);
}

/** One SSE delta per content chunk, then a terminating `[DONE]` — the shape `@ai-sdk/openai-compatible` expects when it requests `stream: true`. */
function writeStreamedReply(response: ServerResponse, reply: string): void {
	response.writeHead(200, {
		"content-type": "text/event-stream",
		"cache-control": "no-cache",
		connection: "keep-alive",
	});
	const chunk = (delta: Record<string, unknown>, finishReason: string | null) =>
		JSON.stringify({
			id: "chatcmpl-e2e-stub",
			object: "chat.completion.chunk",
			created: 0,
			model: "e2e-stub-model",
			choices: [{ index: 0, delta, finish_reason: finishReason }],
		});
	response.write(`data: ${chunk({ role: "assistant", content: "" }, null)}\n\n`);
	response.write(`data: ${chunk({ content: reply }, null)}\n\n`);
	response.write(`data: ${chunk({}, "stop")}\n\n`);
	response.write("data: [DONE]\n\n");
	response.end();
}

/**
 * Answers with one shell tool call. Under Manual approval Kilo asks the user
 * before running it, so the chat waits on an approval for as long as a spec
 * leaves it unanswered.
 */
function writeToolCallReply(response: ServerResponse, stream: boolean): void {
	const toolCall = {
		id: "call_e2e_approval",
		type: "function",
		function: {
			name: "bash",
			arguments: JSON.stringify({
				// Harmless, and not on Kilo's allow-list ("*": "ask"), so it
				// always waits for approval; `echo` would run unasked.
				command: "true e2e-approval",
				description: "A no-op the e2e approval test never approves",
			}),
		},
	};
	if (!stream) {
		response.writeHead(200, { "content-type": "application/json" });
		response.end(
			JSON.stringify({
				id: "chatcmpl-e2e-stub",
				object: "chat.completion",
				created: 0,
				model: "e2e-stub-model",
				choices: [
					{
						index: 0,
						message: { role: "assistant", content: null, tool_calls: [toolCall] },
						finish_reason: "tool_calls",
					},
				],
				usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
			}),
		);
		return;
	}
	response.writeHead(200, {
		"content-type": "text/event-stream",
		"cache-control": "no-cache",
		connection: "keep-alive",
	});
	const chunk = (delta: Record<string, unknown>, finishReason: string | null) =>
		JSON.stringify({
			id: "chatcmpl-e2e-stub",
			object: "chat.completion.chunk",
			created: 0,
			model: "e2e-stub-model",
			choices: [{ index: 0, delta, finish_reason: finishReason }],
		});
	response.write(`data: ${chunk({ role: "assistant", content: "" }, null)}\n\n`);
	response.write(
		`data: ${chunk(
			{
				tool_calls: [{ index: 0, ...toolCall }],
			},
			null,
		)}\n\n`,
	);
	response.write(`data: ${chunk({}, "tool_calls")}\n\n`);
	response.write("data: [DONE]\n\n");
	response.end();
}

/**
 * Opens the stream and never finishes it, so the chat stays working for as
 * long as a spec needs it to. The connection closes when Kilo aborts the turn
 * or the stub shuts down (`closeAllConnections`).
 */
function writeHeldReply(response: ServerResponse): void {
	response.writeHead(200, {
		"content-type": "text/event-stream",
		"cache-control": "no-cache",
		connection: "keep-alive",
	});
	response.write(
		`data: ${JSON.stringify({
			id: "chatcmpl-e2e-stub",
			object: "chat.completion.chunk",
			created: 0,
			model: "e2e-stub-model",
			choices: [{ index: 0, delta: { role: "assistant", content: "" }, finish_reason: null }],
		})}\n\n`,
	);
}

function readBody(request: IncomingMessage): Promise<Buffer> {
	return new Promise((resolve, reject) => {
		const chunks: Buffer[] = [];
		request.on("data", (chunk: Buffer) => chunks.push(chunk));
		request.on("end", () => resolve(Buffer.concat(chunks)));
		request.on("error", reject);
	});
}

function listen(server: Server): Promise<void> {
	return new Promise((resolve, reject) => {
		server.once("error", reject);
		server.listen(0, "127.0.0.1", () => {
			server.off("error", reject);
			resolve();
		});
	});
}
