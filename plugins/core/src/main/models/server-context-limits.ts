import { isWithinCustomModelLimitRange } from "../../contracts";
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

const ROUTER_CONCURRENCY = 4;

/** The base URL without its trailing `/v1`, from the parsed path so a host named `v1` stays. */
function serverRoot(base: string): string {
	const url = new URL(base);
	const pathname = url.pathname.replace(/\/v1$/, "").replace(/\/+$/, "");
	return url.origin + pathname;
}

function contextOf(props: Record<string, unknown> | undefined | null): number | undefined {
	const settings = props?.default_generation_settings;
	const context = isRecord(settings) ? settings.n_ctx : undefined;
	return isWithinCustomModelLimitRange(context, "contextWindow") ? context : undefined;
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
	const root = serverRoot(base);

	/** Null when no answer comes, undefined for an answer that isn't llama.cpp's. */
	const readProps = async (query = ""): Promise<Record<string, unknown> | undefined | null> => {
		const answer = await requestServer(`${root}/props${query}`, request, options).catch(() => null);
		if (!answer) return null;
		const { body } = answer;
		return isRecord(body) && isRecord(body.default_generation_settings) ? body : undefined;
	};

	const server = await readProps();
	if (server === null) return {};
	if (server?.role === "router") {
		return readRouterContexts(request.modelIds, (modelId) =>
			readProps(`?model=${encodeURIComponent(modelId)}&autoload=false`),
		);
	}
	const contextFor = server ? () => contextOf(server) : await listedContexts(request, options);
	return Object.fromEntries(
		request.modelIds.flatMap((modelId) => {
			const context = contextFor(modelId);
			return context === undefined ? [] : [[modelId, context] as const];
		}),
	);
}

/**
 * Asks about a few models at a time: a request's timeout starts when it is
 * made, so ones queued behind many others would time out unsent. One that
 * gets no answer ends it, or a router that hangs would take its timeout for
 * every model.
 */
async function readRouterContexts(
	modelIds: readonly string[],
	readModel: (modelId: string) => Promise<Record<string, unknown> | undefined | null>,
): Promise<Record<string, number>> {
	const found = new Map<string, number>();
	const waiting = [...modelIds];
	const askInTurn = async () => {
		for (let modelId = waiting.shift(); modelId !== undefined; modelId = waiting.shift()) {
			const props = await readModel(modelId);
			if (props === null) waiting.length = 0;
			const context = contextOf(props);
			if (context !== undefined) found.set(modelId, context);
		}
	};
	await Promise.all(Array.from({ length: ROUTER_CONCURRENCY }, askInTurn));
	return Object.fromEntries(found);
}

async function listedContexts(request: ServerContextRequest, options: ServerContextOptions) {
	const listed = await listServerModels(request, options).catch(() => []);
	const contexts = new Map(listed.map((model) => [model.id, model.contextWindow]));
	return (modelId: string) => contexts.get(modelId);
}
