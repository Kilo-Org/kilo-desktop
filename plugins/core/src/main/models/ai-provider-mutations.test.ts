import { describe, expect, it } from "vitest";

import {
	connectAiProvider,
	disconnectAiProvider,
	readCustomAiProvider,
	saveCustomAiProvider,
} from "./ai-provider-mutations";
import { MASKED_API_KEY } from "./custom-ai-provider";
import { createFakeKiloClient } from "./test-kilo-client";

const custom = {
	aiProviderId: "my-provider",
	name: "My Provider",
	baseUrl: "https://example.com/v1",
	models: [{ modelId: "model-1", name: "Model One" }],
};

describe("connectAiProvider", () => {
	it("stores the key then disposes so the AI providers reload", async () => {
		const fake = createFakeKiloClient();
		await connectAiProvider(fake.client, "anthropic", " sk-ant ");
		expect(fake.calls.set).toEqual([{ aiProviderId: "anthropic", key: "sk-ant" }]);
		expect(fake.calls.dispose).toBe(1);
	});
});

describe("disconnectAiProvider", () => {
	it("removes the key and disposes for a catalog AI provider", async () => {
		const fake = createFakeKiloClient();
		await disconnectAiProvider(fake.client, "anthropic");
		expect(fake.calls.remove).toEqual(["anthropic"]);
		expect(fake.calls.update).toEqual([]);
		expect(fake.calls.dispose).toBe(1);
	});

	it("deletes a custom provider's entry with a null sentinel", async () => {
		const fake = createFakeKiloClient({
			config: {
				provider: {
					vllm: {
						npm: "@ai-sdk/openai-compatible",
						name: "vLLM",
						options: { baseURL: "http://127.0.0.1:8000/v1" },
					},
				},
			},
		});
		await disconnectAiProvider(fake.client, "vllm");
		expect(fake.calls.remove).toEqual(["vllm"]);
		expect(fake.calls.update).toEqual([{ provider: { vllm: null } }]);
		expect(fake.calls.dispose).toBe(2);
	});

	it("keeps the custom entry when removing the key fails", async () => {
		const fake = createFakeKiloClient({
			config: { provider: { vllm: { npm: "@ai-sdk/openai-compatible" } } },
		});
		fake.client.removeApiKey = async () => {
			throw new Error("credential store unavailable");
		};
		await expect(disconnectAiProvider(fake.client, "vllm")).rejects.toThrow(
			"credential store unavailable",
		);
		expect(fake.calls.update).toEqual([]);
		expect(fake.calls.dispose).toBe(0);
	});
});

describe("saveCustomAiProvider", () => {
	it("stores the key before writing the entry and never puts the key in config", async () => {
		const fake = createFakeKiloClient();
		await saveCustomAiProvider(fake.client, { ...custom, apiKey: " sk-test " });
		expect(fake.calls.update).toEqual([
			{
				provider: {
					"my-provider": {
						npm: "@ai-sdk/openai-compatible",
						name: "My Provider",
						options: { baseURL: "https://example.com/v1" },
						models: { "model-1": { name: "Model One" } },
					},
				},
			},
		]);
		expect(JSON.stringify(fake.calls.update)).not.toContain("sk-test");
		expect(fake.calls.set).toEqual([{ aiProviderId: "my-provider", key: "sk-test" }]);
		expect(fake.calls.order).toEqual(["set", "update"]);
		expect(fake.calls.dispose).toBe(2);
	});

	it("doesn't write config when storing the key fails", async () => {
		const fake = createFakeKiloClient();
		fake.client.setApiKey = async () => {
			throw new Error("credential store unavailable");
		};
		await expect(
			saveCustomAiProvider(fake.client, { ...custom, apiKey: "sk-test" }),
		).rejects.toThrow("credential store unavailable");
		expect(fake.calls.update).toEqual([]);
		expect(fake.calls.dispose).toBe(0);
	});

	it("keeps the stored key when the key is omitted or masked, and nulls removed models", async () => {
		const fake = createFakeKiloClient({
			config: {
				provider: {
					"my-provider": {
						npm: "@ai-sdk/openai-compatible",
						models: { gone: { name: "Gone" }, "model-1": { name: "Old" } },
					},
				},
			},
		});
		await saveCustomAiProvider(fake.client, custom);
		await saveCustomAiProvider(fake.client, { ...custom, apiKey: MASKED_API_KEY });

		const patch = fake.calls.update[0]?.provider?.["my-provider"] as {
			models: Record<string, unknown>;
		};
		expect(patch.models["model-1"]).toEqual({ name: "Model One" });
		expect(patch.models.gone).toBeNull();
		expect(fake.calls.set).toEqual([]);
		expect(fake.calls.remove).toEqual([]);
		expect(fake.calls.dispose).toBe(3);
	});

	it("removes the stored key when the key is emptied", async () => {
		const fake = createFakeKiloClient();
		await saveCustomAiProvider(fake.client, { ...custom, apiKey: "" });
		expect(fake.calls.set).toEqual([]);
		expect(fake.calls.remove).toEqual(["my-provider"]);
		expect(fake.calls.dispose).toBe(2);
	});

	it("refuses to keep a stored key or saved headers when the server origin changes", async () => {
		const fake = createFakeKiloClient({
			config: {
				provider: {
					"my-provider": {
						npm: "@ai-sdk/openai-compatible",
						name: "My Provider",
						options: { baseURL: "https://example.com/v1", headers: { "X-Team": "core" } },
						models: { "model-1": { name: "Model One" } },
					},
				},
			},
			list: {
				all: [
					{ id: "my-provider", name: "My Provider", source: "custom", key: "old-key", models: {} },
				],
				connected: ["my-provider"],
			},
		});
		await expect(
			saveCustomAiProvider(fake.client, { ...custom, baseUrl: "https://other.example/v1" }),
		).rejects.toMatchObject({ code: "VALIDATION" });
		expect(fake.calls.order).toEqual([]);

		await expect(
			saveCustomAiProvider(fake.client, {
				...custom,
				baseUrl: "https://other.example/v1",
				apiKey: "new-key",
				headers: { "X-Team": "core" },
			}),
		).rejects.toMatchObject({ code: "VALIDATION" });
		expect(fake.calls.set).toEqual([]);

		await saveCustomAiProvider(fake.client, {
			...custom,
			baseUrl: "https://other.example/v1",
			apiKey: "new-key",
			headers: { "X-Team": "other" },
		});
		expect(fake.calls.set).toEqual([{ aiProviderId: "my-provider", key: "new-key" }]);
		expect(fake.calls.update).toHaveLength(1);
	});

	it("accepts an identical header re-entered for a changed origin", async () => {
		const fake = createFakeKiloClient({
			config: {
				provider: {
					"my-provider": {
						npm: "@ai-sdk/openai-compatible",
						name: "My Provider",
						options: { baseURL: "https://example.com/v1", headers: { "X-Team": "core" } },
						models: { "model-1": { name: "Model One" } },
					},
				},
			},
		});
		await saveCustomAiProvider(fake.client, {
			...custom,
			baseUrl: "https://other.example/v1",
			apiKey: "new-key",
			headers: { "X-Team": "core" },
			explicitHeaders: true,
		});
		expect(fake.calls.set).toEqual([{ aiProviderId: "my-provider", key: "new-key" }]);
		expect(fake.calls.update).toHaveLength(1);
		const providers = fake.config.provider ?? {};
		const options = (providers["my-provider"] as { options: Record<string, unknown> }).options;
		expect(options.headers).toEqual({ "X-Team": "core" });
	});

	it("rejects preserving a key on an origin change even when provider.list omits the provider", async () => {
		const fake = createFakeKiloClient({
			config: {
				provider: {
					"my-provider": {
						npm: "@ai-sdk/openai-compatible",
						name: "My Provider",
						options: { baseURL: "https://example.com/v1" },
						models: { "model-1": { name: "Model One" } },
					},
				},
			},
			// Kilo couldn't load the provider, so it's absent from the list though its key may exist.
			list: { all: [], connected: [] },
		});

		await expect(
			saveCustomAiProvider(fake.client, { ...custom, baseUrl: "https://other.example/v1" }),
		).rejects.toMatchObject({ code: "VALIDATION" });
		expect(fake.calls.order).toEqual([]);

		// An explicit clear is accepted and removes any stored key.
		await saveCustomAiProvider(fake.client, {
			...custom,
			baseUrl: "https://other.example/v1",
			apiKey: "",
		});
		expect(fake.calls.remove).toEqual(["my-provider"]);
	});

	it("removes an inline options.apiKey saved for the old origin when the origin changes", async () => {
		const fake = createFakeKiloClient({
			config: {
				provider: {
					"my-provider": {
						npm: "@ai-sdk/openai-compatible",
						name: "My Provider",
						options: { baseURL: "https://example.com/v1", apiKey: "inline-secret" },
						models: { "model-1": { name: "Model One" } },
					},
				},
			},
			list: {
				all: [{ id: "my-provider", name: "My Provider", source: "custom", models: {} }],
				connected: ["my-provider"],
			},
		});

		await saveCustomAiProvider(fake.client, {
			...custom,
			baseUrl: "https://other.example/v1",
			apiKey: "",
		});

		const providers = fake.config.provider ?? {};
		const options = (providers["my-provider"] as { options: Record<string, unknown> }).options;
		expect(options).not.toHaveProperty("apiKey");
		expect(options.baseURL).toBe("https://other.example/v1");
	});

	it("keeps an inline options.apiKey when only the path changes on the same origin", async () => {
		const fake = createFakeKiloClient({
			config: {
				provider: {
					"my-provider": {
						npm: "@ai-sdk/openai-compatible",
						name: "My Provider",
						options: { baseURL: "https://example.com/v1", apiKey: "inline-secret" },
						models: { "model-1": { name: "Model One" } },
					},
				},
			},
			list: {
				all: [{ id: "my-provider", name: "My Provider", source: "custom", models: {} }],
				connected: ["my-provider"],
			},
		});

		await saveCustomAiProvider(fake.client, { ...custom, baseUrl: "https://example.com/api/v1" });

		const providers = fake.config.provider ?? {};
		const options = (providers["my-provider"] as { options: Record<string, unknown> }).options;
		expect(options.apiKey).toBe("inline-secret");
	});

	it("allows clearing the stored key and headers when the server origin changes", async () => {
		const fake = createFakeKiloClient({
			config: {
				provider: {
					"my-provider": {
						npm: "@ai-sdk/openai-compatible",
						name: "My Provider",
						options: { baseURL: "https://example.com/v1" },
						models: { "model-1": { name: "Model One" } },
					},
				},
			},
			list: {
				all: [
					{ id: "my-provider", name: "My Provider", source: "custom", key: "old-key", models: {} },
				],
				connected: ["my-provider"],
			},
		});
		await saveCustomAiProvider(fake.client, {
			...custom,
			baseUrl: "https://other.example/v1",
			apiKey: "",
		});
		expect(fake.calls.remove).toEqual(["my-provider"]);
		expect(fake.calls.update).toHaveLength(1);
	});

	it("allows changing the path on the same origin while keeping the stored key", async () => {
		const fake = createFakeKiloClient({
			config: {
				provider: {
					"my-provider": {
						npm: "@ai-sdk/openai-compatible",
						name: "My Provider",
						options: { baseURL: "https://example.com/v1" },
						models: { "model-1": { name: "Model One" } },
					},
				},
			},
			list: {
				all: [
					{ id: "my-provider", name: "My Provider", source: "custom", key: "old-key", models: {} },
				],
				connected: ["my-provider"],
			},
		});
		await saveCustomAiProvider(fake.client, { ...custom, baseUrl: "https://example.com/api/v1" });
		expect(fake.calls.update).toHaveLength(1);
		expect(fake.calls.set).toEqual([]);
		expect(fake.calls.remove).toEqual([]);
	});

	it("refuses an entry Kilo couldn't load", async () => {
		const fake = createFakeKiloClient();
		await expect(
			saveCustomAiProvider(fake.client, { ...custom, baseUrl: "ftp://example.com/v1" }),
		).rejects.toMatchObject({ code: "VALIDATION" });
		expect(fake.calls.order).toEqual([]);
	});
});

describe("readCustomAiProvider", () => {
	it("reads a custom provider back, masking its stored key", async () => {
		const fake = createFakeKiloClient({
			config: {
				provider: {
					vllm: {
						npm: "@ai-sdk/openai-compatible",
						name: "vLLM",
						options: { baseURL: "http://127.0.0.1:8000/v1" },
						models: { llama: { name: "Llama" } },
					},
				},
			},
			list: {
				all: [{ id: "vllm", name: "vLLM", source: "config", key: "sk", models: {} }],
				connected: ["vllm"],
			},
		});
		await expect(readCustomAiProvider(fake.client, "vllm")).resolves.toEqual({
			aiProviderId: "vllm",
			name: "vLLM",
			baseUrl: "http://127.0.0.1:8000/v1",
			apiFormat: "openai-compatible",
			apiKey: MASKED_API_KEY,
			models: [{ modelId: "llama", name: "Llama" }],
		});
		await expect(readCustomAiProvider(fake.client, "openai")).resolves.toBeNull();
	});
});
