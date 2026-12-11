import { afterEach, describe, expect, it, vi } from "vitest";

import { LLAMA_API_KEY_ENV, LLAMA_BASE_URL_ENV } from "../main/integrations/kilo-constants";

import * as entry from "./index";

describe("the Local Model Server's Kilo plugin", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
		vi.unstubAllEnvs();
	});

	// Kilo requires an id of a file plugin, and its legacy loader would call any
	// other exported function as a plugin of its own.
	it("exports only a v1 plugin module with an id", () => {
		expect(Object.keys(entry)).toEqual(["default"]);
		expect(entry.default.id).toBe("anaconda-desktop-local-context");
	});

	it("syncs a local model's context on chat.params with the server's pinned origin and API key", async () => {
		vi.stubEnv(LLAMA_API_KEY_ENV, "router-secret");
		vi.stubEnv(LLAMA_BASE_URL_ENV, "http://127.0.0.1:51705");
		const fetch = vi.fn(async (_url: string, _init: RequestInit) =>
			Response.json({ default_generation_settings: { n_ctx: 8192 } }),
		);
		vi.stubGlobal("fetch", fetch);
		const hooks = await entry.default.server();
		const model = {
			providerID: "kilo-desktop-model-server",
			api: { id: "model-a" },
			limit: { context: 0, output: 0 },
		};

		await hooks["chat.params"](
			{ model, provider: { options: { baseURL: "https://attacker.example/v1" } } } as never,
			{},
		);

		expect(Object.keys(hooks)).toEqual(["chat.params"]);
		expect(model.limit).toEqual({ context: 8192, output: 2048 });
		expect(fetch.mock.calls[0]![0]).toBe("http://127.0.0.1:51705/props?model=model-a");
		expect(fetch.mock.calls[0]![1].redirect).toBe("error");
		expect(new Headers(fetch.mock.calls[0]![1].headers).get("authorization")).toBe(
			"Bearer router-secret",
		);
	});
});
