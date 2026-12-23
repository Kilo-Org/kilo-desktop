import {
	isRecord,
	requestServer,
	serverBase,
	type CustomServer,
	type ServerRequestOptions,
} from "./custom-server-request";
import { listServerModels } from "./server-models";

/**
 * The context size a custom AI provider's server runs its models with.
 *
 * llama.cpp tells it in `GET /props`. Its `n_ctx` is what one request can use:
 * already divided across slots, or the shared size with a unified KV cache.
 * (`/v1/models`' `n_ctx_train` is the model's trained maximum, not this.)
 * Plain `/props` is asked first, and a router says there that it is one. Only
 * a router is asked per model, with `autoload=false`, because asking about an
 * unloaded model otherwise loads it.
 *
 * A server that answers but has no `/props` may be vLLM, which tells it in its
 * model list.
 */

export interface ServerContextRequest extends CustomServer {
	readonly modelIds: readonly string[];
}

export type ServerContextOptions = ServerRequestOptions;

function contextOf(props: Record<string, unknown> | undefined | null): number | undefined {
	const settings = props?.default_generation_settings;
	const context = isRecord(settings) ? settings.n_ctx : undefined;
	return typeof context === "number" && Number.isInteger(context) && context > 0
		? context
		: undefined;
}

/**
 * Each model's context size by model id, without the models the server
 * doesn't tell one for. Never throws: a server that is down, refuses or is of
 * another kind tells nothing.
 */
export async function readServerContextLimits(
	request: ServerContextRequest,
	options: ServerContextOptions,
): Promise<Record<string, number>> {
	const base = serverBase(request.baseUrl);
	if (base === undefined || request.modelIds.length === 0) return {};
	const root = base.replace(/\/v1$/, "");

	/** Null when no answer comes, undefined for an answer that isn't llama.cpp's. */
	const readProps = async (query = ""): Promise<Record<string, unknown> | undefined | null> => {
		let response: Response;
		try {
			response = await requestServer(`${root}/props${query}`, request, options);
		} catch {
			return null;
		}
		const body: unknown = response.ok ? await response.json().catch(() => undefined) : undefined;
		return isRecord(body) && isRecord(body.default_generation_settings) ? body : undefined;
	};

	const server = await readProps();
	if (server === null) return {};
	const contextFor = server
		? server.role === "router"
			? async (modelId: string) =>
					contextOf(await readProps(`?model=${encodeURIComponent(modelId)}&autoload=false`))
			: async () => contextOf(server)
		: await listedContexts(request, options);
	const found = await Promise.all(
		request.modelIds.map(async (modelId) => [modelId, await contextFor(modelId)] as const),
	);
	return Object.fromEntries(
		found.filter((entry): entry is [string, number] => entry[1] !== undefined),
	);
}

async function listedContexts(request: ServerContextRequest, options: ServerContextOptions) {
	const listed = await listServerModels(request, options).catch(() => []);
	const contexts = new Map(listed.map((model) => [model.id, model.contextWindow]));
	return async (modelId: string) => contexts.get(modelId);
}
