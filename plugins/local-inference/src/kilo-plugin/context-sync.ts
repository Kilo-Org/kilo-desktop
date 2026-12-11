import {
	applyContextLimit,
	LOCAL_PROVIDER_ID,
	readContextSize,
	type LimitedModel,
	type RequestParams,
} from "./context-limit";

const CACHE_TTL_MS = 10_000;
const PROPS_TIMEOUT_MS = 1_500;

export interface ChatParamsInput {
	model: LimitedModel & { providerID: string; api: { id: string } };
}

export interface ContextSyncOptions {
	fetch(url: string, init: RequestInit): Promise<Response>;
	/** The Local Model Server's API key, as the Kilo server's environment carries it. */
	apiKey: string | undefined;
	/** The Local Model Server's loopback base URL, as the Kilo server's environment carries it. */
	baseUrl: string | undefined;
	now?(): number;
}

export type ContextSync = (input: ChatParamsInput, output: RequestParams) => Promise<void>;

/**
 * Keeps Kilo's context limit for a Local Model Server model equal to the
 * context llama.cpp actually runs it with, so Kilo compacts a chat before it
 * overflows. The provider entry carries no limit, and only llama.cpp knows the
 * effective size (its own default, `--fit`, `--parallel`), so the size is read
 * from `/props` at request time.
 *
 * This is a stopgap that relies on unsupported behaviour: `chat.params` is
 * handed the live model object from Kilo's provider state, and writing its
 * `limit` changes what overflow detection and `GET /provider` see. Kilo
 * rebuilds that state about hourly and on instance dispose, so the limit is
 * written again on every request rather than once.
 *
 * It fails open. `/props` answers only for a loaded model and nothing here
 * loads one, so the first request to a cold model keeps the limit it had and
 * the next request corrects it. Failures are not cached; an answer is reused
 * for a few seconds so a tool-call loop does not ask on every step.
 */
export function createContextSync(options: ContextSyncOptions): ContextSync {
	const now = options.now ?? Date.now;
	const origin = loopbackOrigin(options.baseUrl);
	const cache = new Map<string, { contextSize: number; expiresAt: number }>();
	const inflight = new Map<string, Promise<number | undefined>>();

	function pruneExpired(at: number): void {
		for (const [key, entry] of cache) {
			if (at >= entry.expiresAt) cache.delete(key);
		}
	}

	async function fetchContextSize(propsUrl: string): Promise<number | undefined> {
		const response = await options.fetch(propsUrl, {
			headers: options.apiKey ? { Authorization: `Bearer ${options.apiKey}` } : {},
			redirect: "error",
			signal: AbortSignal.timeout(PROPS_TIMEOUT_MS),
		});
		if (!response.ok) {
			await response.body?.cancel().catch(() => undefined);
			return undefined;
		}
		const contextSize = readContextSize(await response.json());
		if (contextSize === undefined) return undefined;
		const at = now();
		pruneExpired(at);
		cache.set(propsUrl, { contextSize, expiresAt: at + CACHE_TTL_MS });
		return contextSize;
	}

	function contextSizeAt(propsUrl: string): Promise<number | undefined> {
		const cached = cache.get(propsUrl);
		if (cached) {
			if (now() < cached.expiresAt) return Promise.resolve(cached.contextSize);
			cache.delete(propsUrl);
		}
		const pending = inflight.get(propsUrl);
		if (pending) return pending;
		const request = fetchContextSize(propsUrl).finally(() => {
			if (inflight.get(propsUrl) === request) inflight.delete(propsUrl);
		});
		inflight.set(propsUrl, request);
		return request;
	}

	return async (input, output) => {
		try {
			if (!origin || input.model.providerID !== LOCAL_PROVIDER_ID) return;
			const propsUrl = `${origin}/props?model=${encodeURIComponent(input.model.api.id)}`;
			const contextSize = await contextSizeAt(propsUrl);
			if (contextSize !== undefined) applyContextLimit(input.model, output, contextSize);
		} catch {
			// A failed sync must never fail the chat request it rides on.
		}
	};
}

/** `/props` sits on LocalChatProxy's loopback origin, never an external host. */
function loopbackOrigin(baseUrl: string | undefined): string | undefined {
	if (typeof baseUrl !== "string" || !URL.canParse(baseUrl)) return undefined;
	const url = new URL(baseUrl);
	if (url.protocol !== "http:" || url.hostname !== "127.0.0.1") return undefined;
	return url.origin;
}
