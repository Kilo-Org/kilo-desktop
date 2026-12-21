import { describe, expect, it } from "vitest";

import {
	DEFAULT_LOCAL_CONTEXT_LENGTH,
	effectiveLaunchFlags,
	resolveContextLimits,
} from "./context-limits";

describe("resolveContextLimits", () => {
	it("uses the person's context length setting first", () => {
		expect(
			resolveContextLimits({ settings: { contextLength: 8192 } }, { contextLength: 65_536 }),
		).toEqual({ contextLength: 8192, maxOutputTokens: 1638, source: "settings" });
	});

	it("uses the recipe's context length when the person set none", () => {
		expect(resolveContextLimits({}, { contextLength: 65_536 })).toEqual({
			contextLength: 65_536,
			maxOutputTokens: 13_107,
			source: "recipe",
		});
	});

	it("counts a raw context flag as the resolved value, as llama.cpp would run it", () => {
		expect(resolveContextLimits({ settings: { llamaFlags: { c: "16384" } } }, null)).toEqual({
			contextLength: 16_384,
			maxOutputTokens: 3276,
			source: "flag",
		});
		expect(
			resolveContextLimits(
				{ settings: { contextLength: 8192, llamaFlags: { "ctx-size": "16384" } } },
				null,
			).contextLength,
		).toBe(16_384);
		expect(
			resolveContextLimits({}, { contextLength: 65_536, llamaFlags: { ctx: "131072" } })
				.contextLength,
		).toBe(131_072);
	});

	it("ignores a recipe's context flag when the person set their own context length", () => {
		expect(
			resolveContextLimits(
				{ settings: { contextLength: 8192 } },
				{ llamaFlags: { "ctx-size": "131072" } },
			),
		).toMatchObject({ contextLength: 8192, source: "settings" });
	});

	it("falls back to the model maximum, then the default, for a flag llama.cpp sizes itself", () => {
		expect(
			resolveContextLimits(
				{ settings: { llamaFlags: { "ctx-size": "0" } }, maxContextLength: 40_960 },
				null,
			).contextLength,
		).toBe(40_960);
		expect(
			resolveContextLimits({ settings: { llamaFlags: { "ctx-size": "auto" } } }, null)
				.contextLength,
		).toBe(DEFAULT_LOCAL_CONTEXT_LENGTH);
	});

	it("defaults to 64K when nothing sets a context length", () => {
		expect(resolveContextLimits({}, null)).toEqual({
			contextLength: 65_536,
			maxOutputTokens: 13_107,
			source: "default",
		});
	});

	it("caps the default at the model's catalog maximum", () => {
		expect(resolveContextLimits({ maxContextLength: 8192 }, null)).toMatchObject({
			contextLength: 8192,
			source: "default",
		});
		expect(resolveContextLimits({ maxContextLength: 131_072 }, null).contextLength).toBe(65_536);
	});

	it("keeps a context length the person set above the model's maximum", () => {
		expect(
			resolveContextLimits({ settings: { contextLength: 65_536 }, maxContextLength: 8192 }, null)
				.contextLength,
		).toBe(65_536);
	});

	it("clamps raw flag values to the supported range", () => {
		expect(
			resolveContextLimits({ settings: { llamaFlags: { c: "64" } } }, null).contextLength,
		).toBe(256);
		expect(
			resolveContextLimits({ settings: { llamaFlags: { c: "99999999" } } }, null).contextLength,
		).toBe(1_048_576);
	});

	it("reserves maxResponseTokens for output instead of 20% of the context", () => {
		expect(
			resolveContextLimits({ settings: { contextLength: 8192, maxResponseTokens: 512 } }, null)
				.maxOutputTokens,
		).toBe(512);
	});

	it("counts a raw predict flag as maxResponseTokens", () => {
		expect(
			resolveContextLimits({ settings: { llamaFlags: { "n-predict": "1024" } } }, null)
				.maxOutputTokens,
		).toBe(1024);
		expect(resolveContextLimits({}, { llamaFlags: { n: "2048" } }).maxOutputTokens).toBe(2048);
	});

	// The proxy drops the request's max_tokens for the person's own predict flag,
	// and sends the setting as max_tokens otherwise, over a recipe's flag.
	it("reserves what generation follows: own predict flag, the setting, then the recipe's flag", () => {
		expect(
			resolveContextLimits(
				{ settings: { maxResponseTokens: 300, llamaFlags: { predict: "1024" } } },
				null,
			).maxOutputTokens,
		).toBe(1024);
		expect(
			resolveContextLimits({ settings: { maxResponseTokens: 300 } }, { llamaFlags: { n: "2048" } })
				.maxOutputTokens,
		).toBe(300);
		expect(
			resolveContextLimits(
				{ settings: { maxResponseTokens: 300, llamaFlags: { "n-predict": "-1" } } },
				null,
			).maxOutputTokens,
		).toBe(13_107);
	});

	it("ignores an unlimited predict flag", () => {
		expect(
			resolveContextLimits({ settings: { llamaFlags: { "n-predict": "-1" } } }, null)
				.maxOutputTokens,
		).toBe(13_107);
	});

	it("never reserves more output than the context holds", () => {
		expect(
			resolveContextLimits({ settings: { contextLength: 4096, maxResponseTokens: 8192 } }, null)
				.maxOutputTokens,
		).toBe(4096);
	});
});

describe("effectiveLaunchFlags", () => {
	it("keeps one alias per setting: the person's over the recipe's", () => {
		expect(
			effectiveLaunchFlags(
				{ settings: { llamaFlags: { "n-predict": "1024", "flash-attn": "on" } } },
				{ llamaFlags: { n: "2048", temp: "0.6", "n-gpu-layers": "99" } },
			),
		).toEqual({ "n-predict": "1024", temp: "0.6", "flash-attn": "on", "n-gpu-layers": "99" });
	});

	it("keeps the alias the limits read when one layer names a setting twice", () => {
		const flags = effectiveLaunchFlags(
			{
				settings: {
					llamaFlags: { "ctx-size": "8192", c: "16384", temperature: "0.5", temp: "0.2" },
				},
			},
			null,
		);

		expect(flags).toEqual({ c: "16384", temp: "0.2" });
		expect(
			resolveContextLimits({ settings: { llamaFlags: { "ctx-size": "8192", c: "16384" } } }, null)
				.contextLength,
		).toBe(16_384);
	});
});
