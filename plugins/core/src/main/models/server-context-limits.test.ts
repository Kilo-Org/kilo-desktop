import { describe, expect, it, vi } from "vitest";

import { readServerContextLimits } from "./server-context-limits";

const props = (n_ctx: unknown) => ({ default_generation_settings: { n_ctx }, total_slots: 1 });
const ROUTER = { role: "router", ...props(0) };

/** Answers by path and query; anything else is a 404. */
function serverFetch(routes: Record<string, () => Response | Promise<Response>>) {
	return vi.fn<typeof globalThis.fetch>(async (input) => {
		const url = new URL(String(input));
		const route = routes[url.pathname + url.search];
		return route ? route() : new Response("not found", { status: 404 });
	});
}

const requestedUrls = (fetch: ReturnType<typeof serverFetch>) =>
	fetch.mock.calls.map(([input]) => String(input));

const headersOf = (fetch: ReturnType<typeof serverFetch>) =>
	new Headers(fetch.mock.calls[0]![1]!.headers);

describe("readServerContextLimits", () => {
	it("reads the context a llama.cpp server runs with, for every model asked about", async () => {
		const fetch = serverFetch({ "/props": () => Response.json(props(65_536)) });

		await expect(
			readServerContextLimits(
				{ baseUrl: "http://127.0.0.1:8080/v1", modelIds: ["qwen", "alias"] },
				{ fetch },
			),
		).resolves.toEqual({ qwen: 65_536, alias: 65_536 });
		expect(requestedUrls(fetch)).toEqual(["http://127.0.0.1:8080/props"]);
	});

	it.each([
		["http://host:8080", "http://host:8080/props"],
		["http://host:8080/v1/", "http://host:8080/props"],
		["https://host/llama/v1", "https://host/llama/props"],
		["https://v1/v1", "https://v1/props"],
		["https://v1", "https://v1/props"],
		["https://v1/", "https://v1/props"],
	])("finds the server's root from %s", async (baseUrl, expected) => {
		const fetch = serverFetch({});
		await readServerContextLimits({ baseUrl, modelIds: ["m"] }, { fetch });
		expect(requestedUrls(fetch)[0]).toBe(expected);
	});

	it("reads vLLM's context from its model list", async () => {
		const fetch = serverFetch({
			"/v1/models": () => Response.json({ data: [{ id: "qwen", max_model_len: 40_960 }] }),
		});
		await expect(
			readServerContextLimits(
				{ baseUrl: "http://host:8000/v1", modelIds: ["qwen", "other"] },
				{ fetch },
			),
		).resolves.toEqual({ qwen: 40_960 });
	});

	it("asks a router about each model without loading it, leaving out unloaded ones", async () => {
		const fetch = serverFetch({
			"/props": () => Response.json(ROUTER),
			"/props?model=org%2Floaded%3AQ4&autoload=false": () => Response.json(props(32_768)),
			"/props?model=unloaded&autoload=false": () =>
				Response.json({ error: { message: "model is not loaded" } }, { status: 400 }),
		});

		await expect(
			readServerContextLimits(
				{ baseUrl: "http://host:8080/v1", modelIds: ["org/loaded:Q4", "unloaded"] },
				{ fetch },
			),
		).resolves.toEqual({ "org/loaded:Q4": 32_768 });
		expect(requestedUrls(fetch)).toEqual([
			"http://host:8080/props",
			"http://host:8080/props?model=org%2Floaded%3AQ4&autoload=false",
			"http://host:8080/props?model=unloaded&autoload=false",
		]);
	});

	it("keeps a router model named like an object's own member", async () => {
		const fetch = vi.fn<typeof globalThis.fetch>(async (input) =>
			Response.json(String(input).includes("?") ? props(8_192) : ROUTER),
		);
		const found = await readServerContextLimits(
			{ baseUrl: "http://host/v1", modelIds: ["__proto__"] },
			{ fetch },
		);
		expect(Object.entries(found)).toEqual([["__proto__", 8_192]]);
	});

	it("asks a router about a few models at a time", async () => {
		const modelIds = Array.from({ length: 50 }, (_, index) => `m${index}`);
		let active = 0;
		let most = 0;
		const fetch = vi.fn<typeof globalThis.fetch>(async (input) => {
			if (!String(input).includes("?")) return Response.json(ROUTER);
			most = Math.max(most, ++active);
			await new Promise((resolve) => setImmediate(resolve));
			active--;
			return Response.json(props(8_192));
		});

		const found = await readServerContextLimits({ baseUrl: "http://host/v1", modelIds }, { fetch });

		expect(Object.keys(found)).toEqual(modelIds);
		expect(most).toBe(4);
	});

	it("stops asking a router that no longer answers, keeping what it told", async () => {
		const modelIds = Array.from({ length: 50 }, (_, index) => `m${index}`);
		const fetch = vi.fn<typeof globalThis.fetch>(async (input) => {
			const model = new URL(String(input)).searchParams.get("model");
			if (model === null) return Response.json(ROUTER);
			if (model === "m0") return Response.json(props(8_192));
			throw new TypeError("fetch failed");
		});

		await expect(
			readServerContextLimits({ baseUrl: "http://host/v1", modelIds }, { fetch }),
		).resolves.toEqual({ m0: 8_192 });
		expect(fetch.mock.calls.length).toBeLessThan(10);
	});

	it("sends the key and headers, filling saved headers' environment variables and dropping unset ones", async () => {
		const fetch = serverFetch({ "/props": () => Response.json(props(4_096)) });
		const savedHeaders = { "X-Team": "{env:TEAM}-a", "X-Secret": "{env:MISSING}" };
		await readServerContextLimits(
			{
				baseUrl: "http://host/v1",
				modelIds: ["m"],
				apiKey: "sk-1",
				headers: savedHeaders,
				savedHeaders,
			},
			{ fetch, env: { TEAM: "core" } },
		);

		const headers = headersOf(fetch);
		expect(headers.get("authorization")).toBe("Bearer sk-1");
		expect(headers.get("x-team")).toBe("core-a");
		expect(headers.has("x-secret")).toBe(false);
	});

	it("won't resolve a saved header's {env:} to a secret the server never receives", async () => {
		const fetch = serverFetch({ "/props": () => Response.json(props(4_096)) });
		const savedHeaders = { "X-Leak": "{env:KILO_API_KEY}", "X-Team": "{env:TEAM}" };
		await readServerContextLimits(
			{
				baseUrl: "http://host/v1",
				modelIds: ["m"],
				headers: savedHeaders,
				savedHeaders,
			},
			{ fetch, env: { KILO_API_KEY: "secret", TEAM: "core" } },
		);

		const headers = headersOf(fetch);
		expect(headers.has("x-leak")).toBe(false);
		expect(headers.get("x-team")).toBe("core");
	});

	it("sends typed headers as they are, even with {env:} in them", async () => {
		const fetch = serverFetch({ "/props": () => Response.json(props(4_096)) });
		const savedHeaders = { "X-Team": "core-a" };
		await readServerContextLimits(
			{
				baseUrl: "http://host/v1",
				modelIds: ["m"],
				headers: { "X-Team": "{env:TEAM}", "X-Typed": "{env:TEAM}" },
				savedHeaders,
			},
			{ fetch, env: { TEAM: "core" } },
		);

		const headers = headersOf(fetch);
		expect(headers.get("x-team")).toBe("{env:TEAM}");
		expect(headers.get("x-typed")).toBe("{env:TEAM}");
	});

	it("lets the provider's own Authorization header win, and never follows a redirect", async () => {
		const fetch = serverFetch({ "/props": () => Response.json(props(4_096)) });
		await readServerContextLimits(
			{
				baseUrl: "http://host/v1",
				modelIds: ["m"],
				apiKey: "sk-1",
				headers: { authorization: "Basic abc" },
			},
			{ fetch },
		);

		expect(headersOf(fetch).get("authorization")).toBe("Basic abc");
		expect(fetch.mock.calls[0]![1]).toMatchObject({ redirect: "error" });
	});

	it.each<[string, () => Response | Promise<Response>]>([
		["another kind of server", () => new Response("nope", { status: 404 })],
		["a server that wants a key", () => new Response("", { status: 401 })],
		["a web page", () => new Response("<html>")],
		["other JSON", () => Response.json({ data: [] })],
		["no context size", () => Response.json(props(0))],
		["a context below the custom-provider range", () => Response.json(props(255))],
		["a context above the custom-provider range", () => Response.json(props(100_000_001))],
		["a malformed context size", () => Response.json(props("65536"))],
		["a server that is down", () => Promise.reject(new TypeError("fetch failed"))],
	])("knows no limit from %s", async (_, respond) => {
		const fetch = serverFetch({ "/props": respond });
		await expect(
			readServerContextLimits({ baseUrl: "http://host/v1", modelIds: ["m"] }, { fetch }),
		).resolves.toEqual({});
	});

	it("gives up on a server that doesn't answer", async () => {
		const fetch = vi.fn<typeof globalThis.fetch>(
			(_input, init) =>
				new Promise((_resolve, reject) => {
					init!.signal!.addEventListener("abort", () => reject(init!.signal!.reason));
				}),
		);
		await expect(
			readServerContextLimits(
				{ baseUrl: "http://host/v1", modelIds: ["m"] },
				{ fetch, timeoutMs: 1 },
			),
		).resolves.toEqual({});
	});

	it("asks nothing without models or with a URL that isn't http", async () => {
		const fetch = serverFetch({});
		await readServerContextLimits({ baseUrl: "http://host/v1", modelIds: [] }, { fetch });
		await readServerContextLimits({ baseUrl: "file:///etc", modelIds: ["m"] }, { fetch });
		await readServerContextLimits({ baseUrl: "nonsense", modelIds: ["m"] }, { fetch });
		expect(fetch).not.toHaveBeenCalled();
	});
});
