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
	provider?: { options?: { baseURL?: unknown } };
}

export interface ContextSyncOptions {
	fetch(url: string, init: RequestInit): Promise<Response>;
	/** The Local Model Server's API key, as the Kilo server's environment carries it. */
	apiKey: string | undefined;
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
	const cache = new Map<string, { contextSize: number; expiresAt: number }>();

	async function contextSizeAt(propsUrl: string): Promise<number | undefined> {
		const cached = cache.get(propsUrl);
		if (cached && now() < cached.expiresAt) return cached.contextSize;
		const response = await options.fetch(propsUrl, {
			headers: options.apiKey ? { Authorization: `Bearer ${options.apiKey}` } : {},
			signal: AbortSignal.timeout(PROPS_TIMEOUT_MS),
		});
		if (!response.ok) return undefined;
		const contextSize = readContextSize(await response.json());
		if (contextSize === undefined) return undefined;
		cache.set(propsUrl, { contextSize, expiresAt: now() + CACHE_TTL_MS });
		return contextSize;
	}

	return async (input, output) => {
		try {
			if (input.model.providerID !== LOCAL_PROVIDER_ID) return;
			const propsUrl = propsUrlFor(input);
			if (!propsUrl) return;
			const contextSize = await contextSizeAt(propsUrl);
			if (contextSize !== undefined) applyContextLimit(input.model, output, contextSize);
		} catch {
			// A failed sync must never fail the chat request it rides on.
		}
	};
}

/** `/props` sits at the server root, beside the `/v1` the provider's base URL points at. */
function propsUrlFor(input: ChatParamsInput): string | undefined {
	const baseURL = input.provider?.options?.baseURL;
	if (typeof baseURL !== "string" || !URL.canParse(baseURL)) return undefined;
	return `${new URL(baseURL).origin}/props?model=${encodeURIComponent(input.model.api.id)}`;
}
