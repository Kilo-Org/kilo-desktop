import { describe, expect, it, vi } from "vitest";

import { listServerModels } from "./server-models";

const answering = (respond: () => Response | Promise<Response>) =>
	vi.fn<typeof globalThis.fetch>(async () => respond());

const list = (...ids: string[]) =>
	Response.json({ object: "list", data: ids.map((id) => ({ id })) });

describe("listServerModels", () => {
	it("lists the models next to the chat endpoint, once each and in the server's order", async () => {
		const fetch = answering(() => list("qwen", "org/gemma", "qwen"));

		await expect(
			listServerModels({ baseUrl: "http://host:8080/v1/", apiKey: "sk-1" }, { fetch }),
		).resolves.toEqual([{ id: "qwen" }, { id: "org/gemma" }]);

		const [url, init] = fetch.mock.calls[0]!;
		expect(url).toBe("http://host:8080/v1/models");
		expect(new Headers(init!.headers).get("authorization")).toBe("Bearer sk-1");
		expect(init).toMatchObject({ redirect: "error" });
	});

	it("asks an Anthropic-compatible server its way", async () => {
		const fetch = answering(() => list("claude"));
		await listServerModels(
			{ baseUrl: "https://host/v1", apiFormat: "anthropic-messages", apiKey: "sk-1" },
			{ fetch },
		);

		const [url, init] = fetch.mock.calls[0]!;
		const headers = new Headers(init!.headers);
		expect(url).toBe("https://host/v1/models?limit=1000");
		expect(headers.get("x-api-key")).toBe("sk-1");
		expect(headers.get("anthropic-version")).toBe("2023-06-01");
		expect(headers.has("authorization")).toBe(false);
	});

	it("reads vLLM's running context, a bare list, and skips entries without an id or out-of-range contexts", async () => {
		const fetch = answering(() =>
			Response.json([
				{ id: "a", max_model_len: 32_768 },
				{ id: "hosted", max_model_len: 2_000_000 },
				{ id: "tiny", max_model_len: 128 },
				{ id: "huge", max_model_len: 100_000_001 },
				{ id: "b", max_model_len: null },
				{},
				1,
			]),
		);
		await expect(listServerModels({ baseUrl: "http://host/v1" }, { fetch })).resolves.toEqual([
			{ id: "a", contextWindow: 32_768 },
			{ id: "hosted", contextWindow: 2_000_000 },
			{ id: "tiny" },
			{ id: "huge" },
			{ id: "b" },
		]);
	});

	it.each<[string, () => Response | Promise<Response>, RegExp]>([
		[
			"is down",
			() => Promise.reject(new TypeError("fetch failed")),
			/Can't reach http:\/\/host\/v1/,
		],
		["refuses the key", () => new Response("", { status: 401 }), /Check the API key/],
		["has no list there", () => new Response("", { status: 404 }), /usually ends in \/v1/],
		["fails", () => new Response("", { status: 500 }), /error \(500\)/],
		["answers with a web page", () => new Response("<html>"), /didn't return a list/],
	])("says what to do when the server %s", async (_, respond, message) => {
		await expect(
			listServerModels({ baseUrl: "http://host/v1" }, { fetch: answering(respond) }),
		).rejects.toThrow(message);
	});

	it("refuses a URL that isn't http without asking", async () => {
		const fetch = answering(() => list());
		await expect(listServerModels({ baseUrl: "file:///etc" }, { fetch })).rejects.toThrow(/http/);
		expect(fetch).not.toHaveBeenCalled();
	});
});
