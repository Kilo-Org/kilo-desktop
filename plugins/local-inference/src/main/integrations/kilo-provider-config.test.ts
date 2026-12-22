import { describe, expect, it } from "vitest";

import type { LocalModel } from "../../contracts";
import {
	createProviderEntry,
	hiddenContextWindows,
	renderModelPreset,
	requestContextLength,
} from "./kilo-provider-config";

const models: LocalModel[] = [
	{
		id: "qwen-3-a1b2c3d4",
		name: "Qwen 3",
		path: "/models/Qwen 3.gguf",
		available: true,
		addedAt: 1,
	},
	{
		id: "missing-deadbeef",
		name: "Missing",
		path: "/models/missing.gguf",
		available: false,
		addedAt: 2,
	},
];

describe("local provider configuration", () => {
	it("renders only available models into llama.cpp router presets, pinning the context", () => {
		expect(renderModelPreset(models)).toBe(`[qwen-3-a1b2c3d4]
model = /models/Qwen 3.gguf
ctx-size = 65536
`);
	});

	it("caps the default context at the model's maximum", () => {
		expect(renderModelPreset([{ ...models[0]!, maxContextLength: 8192 }])).toBe(`[qwen-3-a1b2c3d4]
model = /models/Qwen 3.gguf
ctx-size = 8192
`);
	});

	it("renders a model's launch recipe under the person's own settings", () => {
		const recipe = {
			title: "Tuned",
			contextLength: 65_536,
			llamaFlags: {
				"ctx-size": "131072",
				"spec-type": "draft-mtp",
				"n-gpu-layers": "999",
				port: "1",
			},
		};
		expect(renderModelPreset([models[0]!], () => recipe)).toBe(`[qwen-3-a1b2c3d4]
model = /models/Qwen 3.gguf
ctx-size = 131072
n-gpu-layers = 999
spec-type = draft-mtp
`);
		expect(
			renderModelPreset(
				[
					{
						...models[0]!,
						settings: { contextLength: 8192, llamaFlags: { "n-gpu-layers": "20" } },
					},
				],
				() => recipe,
			),
		).toBe(`[qwen-3-a1b2c3d4]
model = /models/Qwen 3.gguf
ctx-size = 8192
n-gpu-layers = 20
spec-type = draft-mtp
`);
	});

	it("drops app-managed and multi-line llamaFlags values to prevent INI injection", () => {
		expect(
			renderModelPreset(
				[
					{
						...models[0]!,
						settings: {
							llamaFlags: {
								"flash-attn": "on\nhost = 0.0.0.0",
								"api-key-file": "/tmp/key",
								"n-gpu-layers": "99",
							},
						},
					},
				],
				() => ({
					title: "Tuned",
					llamaFlags: {
						"spec-type": "draft-mtp\r\npath = /etc",
						"model-url": "https://example.test/m.gguf",
						"batch-size": "2048",
					},
				}),
			),
		).toBe(`[qwen-3-a1b2c3d4]
model = /models/Qwen 3.gguf
ctx-size = 65536
batch-size = 2048
n-gpu-layers = 99
`);
	});

	it("writes context length and extra llama.cpp flags into the model preset", () => {
		expect(
			renderModelPreset([
				{
					...models[0]!,
					settings: {
						temperature: 0.2,
						contextLength: 8192,
						maxResponseTokens: 2048,
						llamaFlags: { "n-gpu-layers": "99", "flash-attn": "on" },
					},
				},
			]),
		).toBe(`[qwen-3-a1b2c3d4]
model = /models/Qwen 3.gguf
ctx-size = 8192
flash-attn = on
n-gpu-layers = 99
`);
	});

	it("lets extra arguments override the dedicated context length", () => {
		expect(
			renderModelPreset([
				{
					...models[0]!,
					settings: {
						contextLength: 8192,
						llamaFlags: { "ctx-size": "16384" },
					},
				},
			]),
		).toBe(`[qwen-3-a1b2c3d4]
model = /models/Qwen 3.gguf
ctx-size = 16384
`);
	});

	describe("requestContextLength", () => {
		it("is the context the preset runs the model with", () => {
			expect(requestContextLength(models[0]!, null, {})).toBe(65_536);
			expect(
				requestContextLength({ ...models[0]!, settings: { contextLength: 16_384 } }, null, {}),
			).toBe(16_384);
			expect(requestContextLength({ ...models[0]!, maxContextLength: 8192 }, null, {})).toBe(8192);
		});

		it("splits the context across parallel slots unless the KV cache is unified", () => {
			const model = { ...models[0]!, settings: { contextLength: 32_768 } };
			expect(requestContextLength(model, null, { np: "4" })).toBe(8_192);
			expect(requestContextLength(model, null, { parallel: "4", "kv-unified": "" })).toBe(32_768);
		});

		it("lets the model's own unified-KV flag override the server's, as its other flags do", () => {
			const off = { ...models[0]!, settings: { contextLength: 32_768, llamaFlags: { kvu: "0" } } };
			expect(requestContextLength(off, null, { np: "4", "kv-unified": "" })).toBe(8_192);

			const on = {
				...models[0]!,
				settings: { contextLength: 32_768, llamaFlags: { kvu: "true" } },
			};
			expect(requestContextLength(on, null, { np: "4", "kv-unified": "0" })).toBe(32_768);
		});
	});

	it.each([
		["below the supported range", { c: "64" }, undefined, 256],
		["left to llama.cpp with a known maximum", { "ctx-size": "0" }, 40_960, 40_960],
		["left to llama.cpp with an unknown maximum", { "ctx-size": "0" }, undefined, 65_536],
		["unparsable", { ctx: "auto" }, undefined, 65_536],
		["named by two aliases", { c: "8192", "ctx-size": "16384" }, undefined, 8192],
	])(
		"runs a raw context flag %s at the context Kilo is told",
		(_, llamaFlags, maxContextLength, context) => {
			const model: LocalModel = {
				...models[0]!,
				...(maxContextLength === undefined ? {} : { maxContextLength }),
				settings: { llamaFlags: { ...llamaFlags, "n-gpu-layers": "99" } },
			};

			expect(renderModelPreset([model])).toBe(`[qwen-3-a1b2c3d4]
model = /models/Qwen 3.gguf
ctx-size = ${String(context)}
n-gpu-layers = 99
`);
			expect(
				(
					createProviderEntry([model], "http://127.0.0.1:1/v1").models as Record<
						string,
						{ limit: { context: number } }
					>
				)[model.id]?.limit.context,
			).toBe(context);
		},
	);

	it("writes the person's predict flag over the recipe's alias, at the output Kilo reserves", () => {
		const model: LocalModel = {
			...models[0]!,
			settings: { llamaFlags: { "n-predict": "1024" } },
		};
		const recipeFor = () => ({ title: "Tuned", llamaFlags: { n: "2048" } });

		expect(renderModelPreset([model], recipeFor)).toBe(`[qwen-3-a1b2c3d4]
model = /models/Qwen 3.gguf
ctx-size = 65536
n-predict = 1024
`);
		expect(
			(
				createProviderEntry([model], "http://127.0.0.1:1/v1", recipeFor).models as Record<
					string,
					{ limit: { output: number } }
				>
			)[model.id]?.limit.output,
		).toBe(1024);
	});

	it("creates one OpenAI-compatible provider containing every available model", () => {
		expect(createProviderEntry(models, "http://127.0.0.1:43123/v1")).toEqual({
			npm: "@ai-sdk/openai-compatible",
			name: "Local",
			options: {
				baseURL: "http://127.0.0.1:43123/v1",
				headers: { Authorization: "Bearer {env:ANACONDA_LOCAL_LLAMA_API_KEY}" },
			},
			models: {
				"qwen-3-a1b2c3d4": {
					name: "Qwen 3",
					modalities: { input: ["text"], output: ["text"] },
					limit: { context: 65_536, output: 13_107 },
				},
			},
		});
	});

	it("tells Kilo the same context llama.cpp runs with, and the response reserve", () => {
		const entry = createProviderEntry(
			[{ ...models[0]!, settings: { maxResponseTokens: 1024 } }],
			"http://127.0.0.1:43123/v1",
			() => ({ title: "Tuned", contextLength: 65_536, llamaFlags: {} }),
		);
		expect(entry["models"]).toEqual({
			"qwen-3-a1b2c3d4": expect.objectContaining({ limit: { context: 65_536, output: 1024 } }),
		});
	});

	it("hides the context from Kilo when the proxy replaces its prompt and tools", () => {
		const entry = createProviderEntry(
			[{ ...models[0]!, settings: { includeKiloContext: false } }],
			"http://127.0.0.1:43123/v1",
		);
		expect(entry["models"]).toEqual({
			"qwen-3-a1b2c3d4": expect.objectContaining({ limit: { context: 0, output: 13_107 } }),
		});
	});

	it("states the real context of only the models it hides from Kilo", () => {
		expect(
			hiddenContextWindows([
				{ ...models[0]!, settings: { includeKiloContext: false } },
				{ ...models[0]!, id: "shown" },
			]),
		).toEqual({ "qwen-3-a1b2c3d4": 65_536 });
	});
});
