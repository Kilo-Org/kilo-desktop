import { describe, expect, it } from "vitest";

import {
	emptyForm,
	findDuplicate,
	formFromCustomAiProvider,
	generateProviderID,
	modelLabel,
	needsContext,
	parseTokenLimit,
	toCustomAiProvider,
	validateHeaders,
	type CustomProviderFormState,
} from "./custom-provider";

const row = (
	id: string,
	patch: {
		reasoning?: boolean;
		supportsImages?: boolean;
		contextWindow?: number;
		maxOutputTokens?: number;
	} = {},
) => ({
	rowID: id,
	id,
	reasoning: patch.reasoning ?? false,
	supportsImages: patch.supportsImages ?? false,
	...(patch.contextWindow ? { contextWindow: patch.contextWindow } : {}),
	...(patch.maxOutputTokens ? { maxOutputTokens: patch.maxOutputTokens } : {}),
});

const FILLED: CustomProviderFormState = {
	...emptyForm(),
	name: " Local vLLM ",
	baseURL: " http://127.0.0.1:8000/v1 ",
	models: [row(" qwen ", { reasoning: true })],
};

describe("generateProviderID", () => {
	it("creates a stable provider key from the display name", () => {
		expect(generateProviderID(" Local vLLM ", [])).toBe("local-vllm");
		expect(generateProviderID("Mistrál Cloud", [])).toBe("mistral-cloud");
		expect(generateProviderID("!!!", [])).toBe("custom-provider");
	});

	it("avoids reserved and existing provider keys", () => {
		expect(generateProviderID("Kilo", [])).toBe("kilo-2");
		expect(generateProviderID("Anthropic", ["anthropic", "anthropic-2"])).toBe("anthropic-3");
	});
});

describe("findDuplicate", () => {
	it("finds duplicate normalized model ids", () => {
		expect(findDuplicate([" model-1 ", "model-1"])).toBe("model-1");
		expect(findDuplicate(["a", "", " ", "b"])).toBeUndefined();
	});

	it("treats header names as case insensitive", () => {
		expect(findDuplicate(["Authorization", " authorization "], true)).toBe("authorization");
	});
});

describe("validateHeaders", () => {
	it("needs both a name and a value, once per name", () => {
		expect(validateHeaders([{ rowID: "1", key: "A", value: "1" }])).toBeNull();
		expect(validateHeaders([{ rowID: "1", key: "Authorization", value: " " }])).toBe(
			"Header name and value are both required",
		);
		expect(
			validateHeaders([
				{ rowID: "1", key: "X-Key", value: "1" },
				{ rowID: "2", key: "x-key", value: "2" },
			]),
		).toBe('Header "x-key" is duplicated');
	});
});

describe("toCustomAiProvider", () => {
	it("converts a filled-in form, trimmed, with the key change as the contract reads it", () => {
		expect(
			toCustomAiProvider(
				{
					...FILLED,
					apiFormat: "anthropic-messages",
					headers: [{ rowID: "h", key: " X-Title ", value: " Desktop " }],
				},
				{ aiProviderId: "local-vllm", apiKey: "sk-test" },
			),
		).toEqual({
			value: {
				aiProviderId: "local-vllm",
				name: "Local vLLM",
				baseUrl: "http://127.0.0.1:8000/v1",
				apiFormat: "anthropic-messages",
				apiKey: "sk-test",
				headers: { "X-Title": "Desktop" },
				models: [{ modelId: "qwen", name: "qwen", reasoning: true, attachments: false }],
			},
		});
	});

	it("keeps the stored key when the key wasn't changed", () => {
		const result = toCustomAiProvider(FILLED, { aiProviderId: "vllm", apiKey: undefined });
		expect("value" in result && result.value).not.toHaveProperty("apiKey");
	});

	it.each([
		["a missing name", { name: " " }, "Enter a provider name"],
		[
			"a non-http base URL",
			{ baseURL: "ftp://example.com/v1" },
			"Base URL must start with http:// or https://",
		],
		[
			"an unparseable base URL",
			{ baseURL: "not a url" },
			"Base URL must start with http:// or https://",
		],
		["no models", { models: [row(" ")] }, "At least one model is required"],
	])("rejects %s", (_name, patch, error) => {
		expect(
			toCustomAiProvider({ ...FILLED, ...patch }, { aiProviderId: "vllm", apiKey: undefined }),
		).toEqual({ error });
	});

	it("saves the context and output limits entered", () => {
		const result = toCustomAiProvider(
			{ ...FILLED, models: [row("qwen", { contextWindow: 65_536, maxOutputTokens: 8_192 })] },
			{ aiProviderId: "vllm", apiKey: undefined },
		);
		expect("value" in result && result.value.models[0]).toMatchObject({
			contextWindow: 65_536,
			maxOutputTokens: 8_192,
		});
	});

	it("rejects a max output over half the model's context", () => {
		expect(
			toCustomAiProvider(
				{ ...FILLED, models: [row("qwen", { contextWindow: 4_096, maxOutputTokens: 2_049 })] },
				{ aiProviderId: "vllm", apiKey: undefined },
			),
		).toEqual({
			error:
				'Max output for "qwen" must leave room for the conversation (at most half its context)',
		});
	});

	it("rejects what kilo.core's contract would", () => {
		const result = toCustomAiProvider(FILLED, { aiProviderId: "Bad ID", apiKey: undefined });
		expect(result).toHaveProperty("error");
	});
});

describe("parseTokenLimit", () => {
	it.each([
		["65536", 65_536],
		[" 65,536 ", 65_536],
		["32K", 32_768],
		["128 k", 131_072],
		["256", 256],
		["1048576", 1_048_576],
		["1048577", 1_048_577],
		["2,000,000", 2_000_000],
		["65536k", 67_108_864],
		["100000000", 100_000_000],
	])("reads %s", (text, tokens) => {
		expect(parseTokenLimit(text, "contextWindow")).toBe(tokens);
	});

	it("leaves an empty field unset", () => {
		expect(parseTokenLimit("  ", "contextWindow")).toBeUndefined();
	});

	it.each(["1.5", "1,5", "abc", "6553x", "k", "-1", "0", "255", "100000001", "100000k"])(
		"refuses %s as a context",
		(text) => {
			expect(parseTokenLimit(text, "contextWindow")).toBeNull();
		},
	);

	it("takes a max output down to one token", () => {
		expect(parseTokenLimit("1", "maxOutputTokens")).toBe(1);
		expect(parseTokenLimit("0", "maxOutputTokens")).toBeNull();
	});
});

describe("needsContext", () => {
	it("asks for a context of every named model without one", () => {
		const typed = { ...row("typed"), typed: { contextWindow: "64k" } };
		const rows = [row("qwen", { contextWindow: 32_768 }), row("llama"), typed, row(" ")];
		expect(rows.filter(needsContext).map((model) => model.id)).toEqual(["llama"]);
	});
});

describe("formFromCustomAiProvider", () => {
	it("fills the form from a saved provider, keeping model limits, with an empty key", () => {
		const form = formFromCustomAiProvider({
			aiProviderId: "vllm",
			name: "Local vLLM",
			baseUrl: "http://127.0.0.1:8000/v1",
			apiKey: "********",
			headers: { "X-Title": "Desktop" },
			models: [
				{
					modelId: "llama",
					name: "Llama",
					reasoning: true,
					attachments: true,
					contextWindow: 128_000,
				},
				{ modelId: "small", name: "Small", maxOutputTokens: 4_096 },
			],
		});
		expect(form).toMatchObject({
			name: "Local vLLM",
			apiFormat: "openai-compatible",
			baseURL: "http://127.0.0.1:8000/v1",
			apiKey: "",
			headers: [{ key: "X-Title", value: "Desktop" }],
			models: [
				{ id: "llama", reasoning: true, supportsImages: true, contextWindow: 128_000 },
				{ id: "small", reasoning: false, supportsImages: false, maxOutputTokens: 4_096 },
			],
		});
		const saved = toCustomAiProvider(form, { aiProviderId: "vllm", apiKey: undefined });
		expect("value" in saved && saved.value.models).toEqual([
			{
				modelId: "llama",
				name: "Llama",
				reasoning: true,
				attachments: true,
				contextWindow: 128_000,
			},
			{
				modelId: "small",
				name: "Small",
				reasoning: false,
				attachments: false,
				maxOutputTokens: 4_096,
			},
		]);
	});
});

describe("modelLabel", () => {
	it.each([
		["/Users/me/My Models/gemma-3-4b-it_q4_k_m_2cf33195a03e5c43.gguf", "gemma-3-4b-it (Q4_K_M)"],
		["/models/Qwen3-8B-Q8_0.gguf", "Qwen3-8B (Q8_0)"],
		["C:\\models\\llama.F16.gguf", "llama (F16)"],
		["/models/big-Q4_K_M-00001-of-00003.gguf", "big (Q4_K_M)"],
		["/models/custom.gguf", "custom"],
	])("names the model file %s", (id, label) => {
		expect(modelLabel(id)).toBe(label);
	});

	it.each(["gemma", "org/gemma-3-4b-q4_k_m", "deadbeef_2cf33195a03e5c43"])(
		"keeps the server's own name %s",
		(id) => {
			expect(modelLabel(id)).toBe(id);
		},
	);
});
