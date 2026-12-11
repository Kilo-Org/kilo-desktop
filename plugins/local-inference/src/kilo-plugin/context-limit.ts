/**
 * The Local Model Server's provider id in Kilo's config. Repeated here rather
 * than imported from the contracts, which would pull zod and the kernel into
 * the dependency-free bundle the Kilo server loads.
 */
export const LOCAL_PROVIDER_ID = "kilo-desktop-model-server";

/** The per-slot context size in a llama.cpp `/props` body; the router's own props report 0. */
export function readContextSize(props: unknown): number | undefined {
	if (!isRecord(props)) return undefined;
	const settings = props.default_generation_settings;
	if (!isRecord(settings)) return undefined;
	const contextSize = settings.n_ctx;
	return typeof contextSize === "number" && Number.isInteger(contextSize) && contextSize > 0
		? contextSize
		: undefined;
}

export interface ModelLimit {
	context: number;
	input?: number;
	output: number;
}

export interface LimitedModel {
	limit: ModelLimit;
}

export interface RequestParams {
	maxOutputTokens?: number | undefined;
}

const MIN_OUTPUT_RESERVE = 1024;
// Kilo's own ceiling on output tokens (`OUTPUT_TOKEN_MAX`).
const MAX_OUTPUT_RESERVE = 32_000;

// Output limits this module derived, so a later context change replaces them
// while an output limit that came from Kilo's config is kept.
const derivedOutputLimits = new WeakMap<LimitedModel, number>();

/**
 * Writes `contextSize` into a live Kilo model object's limit. Kilo
 * subtracts the output limit from the context to find the room a prompt has,
 * and treats a missing output limit as 32,000 tokens, which leaves no room at
 * all in a context that size or smaller. A missing or impossible output limit
 * is therefore replaced with a quarter of the context.
 */
export function applyContextLimit(
	model: LimitedModel,
	params: RequestParams,
	contextSize: number,
): void {
	const limit = model.limit;
	limit.context = contextSize;
	const isDerived = derivedOutputLimits.get(model) === limit.output;
	if (isDerived || limit.output <= 0 || limit.output >= contextSize) {
		limit.output = outputReserveFor(contextSize);
		derivedOutputLimits.set(model, limit.output);
	}
	if (params.maxOutputTokens === undefined || params.maxOutputTokens > limit.output) {
		params.maxOutputTokens = limit.output;
	}
}

function outputReserveFor(contextSize: number): number {
	const quarter = Math.floor(contextSize / 4);
	const reserve = Math.min(Math.max(quarter, MIN_OUTPUT_RESERVE), MAX_OUTPUT_RESERVE);
	return Math.max(1, Math.min(reserve, Math.floor(contextSize / 2)));
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
