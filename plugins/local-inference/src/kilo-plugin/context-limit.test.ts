import { describe, expect, it } from "vitest";

import manifest from "../../plugin.json";
import { LOCAL_AI_PROVIDER_ID } from "../contracts";

import { applyContextLimit, LOCAL_PROVIDER_ID, readContextSize } from "./context-limit";

// Trimmed from llama.cpp b11429's `/props?model=<id>` for a loaded model.
const LOADED_PROPS = {
	default_generation_settings: { params: { seed: 4294967295, n_predict: -1 }, n_ctx: 179712 },
	total_slots: 1,
	model_alias: "qwen3-8-27b-q4-k-m-976a24de",
	is_sleeping: false,
};

// The router's own `/props`, which is also what an unrouted request gets.
const ROUTER_PROPS = {
	role: "router",
	max_instances: 1,
	default_generation_settings: { params: null, n_ctx: 0 },
};

describe("readContextSize", () => {
	it("reads the per-slot context size of a loaded model", () => {
		expect(readContextSize(LOADED_PROPS)).toBe(179712);
	});

	it("reads nothing from the router's own props, which report no context", () => {
		expect(readContextSize(ROUTER_PROPS)).toBeUndefined();
	});

	it.each([
		["a missing settings object", {}],
		["a missing n_ctx", { default_generation_settings: {} }],
		["a string", { default_generation_settings: { n_ctx: "4096" } }],
		["a fraction", { default_generation_settings: { n_ctx: 4096.5 } }],
		["a negative size", { default_generation_settings: { n_ctx: -1 } }],
		["a non-object body", "n_ctx: 4096"],
		["null", null],
	])("reads nothing from %s", (_name, body) => {
		expect(readContextSize(body)).toBeUndefined();
	});
});

describe("applyContextLimit", () => {
	const model = (limit: { context: number; input?: number; output: number }) => ({ limit });

	it.each([
		[4096, 1024],
		[32768, 8192],
		[131072, 32000],
	])("gives a model with no limits a %i context and reserves %i for output", (context, output) => {
		const target = model({ context: 0, output: 0 });
		const params = { maxOutputTokens: 32000 };

		applyContextLimit(target, params, context);

		expect(target.limit).toEqual({ context, output });
		expect(params.maxOutputTokens).toBe(output);
	});

	it("keeps an output limit that already fits in the context", () => {
		const target = model({ context: 0, output: 2048 });
		const params = { maxOutputTokens: 2048 };

		applyContextLimit(target, params, 32768);

		expect(target.limit).toEqual({ context: 32768, output: 2048 });
		expect(params.maxOutputTokens).toBe(2048);
	});

	it.each([
		["larger than", 8192],
		["equal to", 4096],
	])("replaces an output limit %s the context", (_name, output) => {
		const target = model({ context: 0, output });

		applyContextLimit(target, { maxOutputTokens: output }, 4096);

		expect(target.limit).toEqual({ context: 4096, output: 1024 });
	});

	it("sets the request's output cap when the server gave none", () => {
		const params: { maxOutputTokens?: number } = {};

		applyContextLimit(model({ context: 0, output: 0 }), params, 4096);

		expect(params.maxOutputTokens).toBe(1024);
	});

	it("leaves a request's smaller output cap alone", () => {
		const params = { maxOutputTokens: 256 };

		applyContextLimit(model({ context: 0, output: 0 }), params, 4096);

		expect(params.maxOutputTokens).toBe(256);
	});

	it("re-derives its own output limit when the context changes", () => {
		const target = model({ context: 0, output: 0 });
		applyContextLimit(target, {}, 4096);

		applyContextLimit(target, {}, 32768);

		expect(target.limit).toEqual({ context: 32768, output: 8192 });
	});

	it("keeps the output reserve below a very small context", () => {
		const target = model({ context: 0, output: 0 });

		applyContextLimit(target, {}, 1024);

		expect(target.limit).toEqual({ context: 1024, output: 512 });
	});

	it("never derives a zero output reserve for a context of 1", () => {
		const target = model({ context: 0, output: 0 });
		const params: { maxOutputTokens?: number } = {};

		applyContextLimit(target, params, 1);

		expect(target.limit).toEqual({ context: 1, output: 1 });
		expect(params.maxOutputTokens).toBe(1);
	});

	it("leaves an input limit alone", () => {
		const target = model({ context: 0, input: 3000, output: 0 });

		applyContextLimit(target, {}, 4096);

		expect(target.limit.input).toBe(3000);
	});
});

describe("the local provider id", () => {
	it("is the one kilo.local-inference publishes its models under", () => {
		expect(LOCAL_PROVIDER_ID).toBe(LOCAL_AI_PROVIDER_ID);
		expect(manifest.contributes.extensions["kilo.core/ai-provider"][0]?.aiProviderId).toBe(
			LOCAL_PROVIDER_ID,
		);
	});
});
