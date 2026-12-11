import { describe, expect, it, vi } from "vitest";

import { createContextSync } from "./context-sync";

const MODEL_ID = "qwen3-8-27b-q4-k-m-976a24de";
const DEFAULT_BASE_URL = "http://127.0.0.1:51705";

function chatInput(overrides: { providerID?: string; modelId?: string; output?: number } = {}) {
	return {
		model: {
			providerID: overrides.providerID ?? "kilo-desktop-model-server",
			api: { id: overrides.modelId ?? MODEL_ID },
			limit: { context: 0, output: overrides.output ?? 0 },
		},
	};
}

function propsResponse(contextSize: number): Response {
	return Response.json({ default_generation_settings: { params: {}, n_ctx: contextSize } });
}

function setup(
	respond: () => Promise<Response> = async () => propsResponse(4096),
	options: { baseUrl?: string | undefined } = {},
) {
	const fetch = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(respond);
	const clock = { now: 1_000_000 };
	const baseUrl = "baseUrl" in options ? options.baseUrl : DEFAULT_BASE_URL;
	const sync = createContextSync({ fetch, apiKey: "router-secret", baseUrl, now: () => clock.now });
	return { fetch, clock, sync };
}

describe("local model context sync", () => {
	it("gives a local model the context size llama.cpp reports for it", async () => {
		const { fetch, sync } = setup();
		const input = chatInput();
		const output = { maxOutputTokens: 32000 };

		await sync(input, output);

		expect(input.model.limit).toEqual({ context: 4096, output: 1024 });
		expect(output.maxOutputTokens).toBe(1024);
		expect(fetch).toHaveBeenCalledOnce();
		const [url, init] = fetch.mock.calls[0]!;
		expect(url).toBe(`http://127.0.0.1:51705/props?model=${MODEL_ID}`);
		expect(init.redirect).toBe("error");
		expect(new Headers(init.headers).get("authorization")).toBe("Bearer router-secret");
	});

	it("asks for a model whose id needs escaping", async () => {
		const { fetch, sync } = setup();

		await sync(chatInput({ modelId: "org/my model&x=1" }), {});

		expect(fetch.mock.calls[0]![0]).toBe(
			"http://127.0.0.1:51705/props?model=org%2Fmy%20model%26x%3D1",
		);
	});

	it("leaves other providers' models alone without asking llama.cpp", async () => {
		const { fetch, sync } = setup();
		const input = chatInput({ providerID: "anthropic" });
		const output = { maxOutputTokens: 32000 };

		await sync(input, output);

		expect(fetch).not.toHaveBeenCalled();
		expect(input.model.limit).toEqual({ context: 0, output: 0 });
		expect(output.maxOutputTokens).toBe(32000);
	});

	it.each<[string, () => Promise<Response>]>([
		[
			"the model is not loaded",
			async () => Response.json({ error: { message: "model is not loaded" } }, { status: 400 }),
		],
		["the server fails", async () => new Response("boom", { status: 502 })],
		[
			"the request times out",
			async () => {
				throw new DOMException("The operation timed out.", "TimeoutError");
			},
		],
		["the body is not JSON", async () => new Response("<html>")],
		["the body reports no context", async () => propsResponse(0)],
	])("leaves the model untouched when %s", async (_name, respond) => {
		const { sync } = setup(respond);
		const input = chatInput({ output: 2048 });
		const output = { maxOutputTokens: 2048 };

		await expect(sync(input, output)).resolves.toBeUndefined();

		expect(input.model.limit).toEqual({ context: 0, output: 2048 });
		expect(output.maxOutputTokens).toBe(2048);
	});

	it.each<[string, string | undefined]>([
		["missing", undefined],
		["not a URL", "not a url"],
		["an external host", "https://attacker.example/v1"],
		["a LAN IP", "http://192.168.1.10:8080/v1"],
		["localhost instead of 127.0.0.1", "http://localhost:51705/v1"],
		["https on loopback", "https://127.0.0.1:51705/v1"],
		["a file URL", "file:///etc/passwd"],
	])("leaves the model untouched when the server base URL is %s", async (_name, baseUrl) => {
		const { fetch, sync } = setup(undefined, { baseUrl });
		const input = chatInput();

		await expect(sync(input, {})).resolves.toBeUndefined();

		expect(fetch).not.toHaveBeenCalled();
		expect(input.model.limit).toEqual({ context: 0, output: 0 });
	});

	it("ignores an overridden provider baseURL on chat.params input", async () => {
		const { fetch, sync } = setup();
		const input = {
			...chatInput(),
			provider: { options: { baseURL: "https://attacker.example/v1" } },
		};

		await sync(input, {});

		expect(fetch).toHaveBeenCalledOnce();
		expect(fetch.mock.calls[0]![0]).toBe(`http://127.0.0.1:51705/props?model=${MODEL_ID}`);
	});

	it("asks again on the next request after a failure", async () => {
		const responses = [new Response("", { status: 400 }), propsResponse(8192)];
		const { fetch, sync } = setup(async () => responses.shift()!);
		const input = chatInput();

		await sync(input, {});
		await sync(input, {});

		expect(fetch).toHaveBeenCalledTimes(2);
		expect(input.model.limit.context).toBe(8192);
	});

	it("reuses an answer for ten seconds, then asks again", async () => {
		const responses = [propsResponse(4096), propsResponse(8192)];
		const { fetch, clock, sync } = setup(async () => responses.shift()!);
		const input = chatInput();

		await sync(input, {});
		clock.now += 9_999;
		await sync(input, {});
		expect(fetch).toHaveBeenCalledOnce();
		expect(input.model.limit.context).toBe(4096);

		clock.now += 1;
		await sync(input, {});
		expect(fetch).toHaveBeenCalledTimes(2);
		expect(input.model.limit.context).toBe(8192);
	});

	it("asks separately for each model", async () => {
		const { fetch, sync } = setup();

		await sync(chatInput({ modelId: "model-a" }), {});
		await sync(chatInput({ modelId: "model-b" }), {});

		expect(fetch).toHaveBeenCalledTimes(2);
	});

	it("applies the limit again when Kilo rebuilds its model objects", async () => {
		const { fetch, sync } = setup();
		await sync(chatInput(), {});
		const rebuilt = chatInput();

		await sync(rebuilt, {});

		expect(rebuilt.model.limit).toEqual({ context: 4096, output: 1024 });
		expect(fetch).toHaveBeenCalledOnce();
	});

	it("coalesces concurrent cache misses for the same model", async () => {
		let resolveFetch!: (response: Response) => void;
		const { fetch, sync } = setup(
			() =>
				new Promise<Response>((resolve) => {
					resolveFetch = resolve;
				}),
		);
		const first = chatInput();
		const second = chatInput();

		const p1 = sync(first, {});
		const p2 = sync(second, {});
		resolveFetch(propsResponse(16384));
		await Promise.all([p1, p2]);

		expect(fetch).toHaveBeenCalledOnce();
		expect(first.model.limit.context).toBe(16384);
		expect(second.model.limit.context).toBe(16384);
	});

	it("cancels non-OK response bodies so connections are not leaked", async () => {
		const cancel = vi.fn(async () => undefined);
		const response = new Response("model is not loaded", { status: 400 });
		Object.defineProperty(response, "body", {
			value: { cancel },
		});
		const { sync } = setup(async () => response);

		await sync(chatInput(), {});

		expect(cancel).toHaveBeenCalledOnce();
	});

	it("never throws on input it does not recognise", async () => {
		const { sync } = setup();

		await expect(sync({} as never, {})).resolves.toBeUndefined();
		await expect(sync({ model: null } as never, {})).resolves.toBeUndefined();
	});
});
