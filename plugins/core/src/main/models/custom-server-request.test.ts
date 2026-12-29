import { describe, expect, it, vi } from "vitest";

import { requestServer } from "./custom-server-request";
import { readServerContextLimits } from "./server-context-limits";
import { listServerModels } from "./server-models";

const SERVER = { baseUrl: "http://host/v1" };
const MEGABYTE = new Uint8Array(1_024 * 1_024).fill(32);

/** A server whose every answer has a body that never ends. */
function endlessServer(status: number) {
	const cancelled = vi.fn();
	const fetch = vi.fn<typeof globalThis.fetch>(
		async () =>
			new Response(
				new ReadableStream({
					pull: (controller) => controller.enqueue(MEGABYTE),
					cancel: cancelled,
				}),
				{ status },
			),
	);
	return { fetch, cancelled };
}

describe("a custom server's response body", () => {
	it.each([400, 404, 500])("is released when the server answers %i", async (status) => {
		const { fetch, cancelled } = endlessServer(status);

		await expect(listServerModels(SERVER, { fetch })).rejects.toThrow();
		await expect(
			readServerContextLimits({ ...SERVER, modelIds: ["m"] }, { fetch }),
		).resolves.toEqual({});

		expect(cancelled).toHaveBeenCalledTimes(fetch.mock.calls.length);
	});

	it("is given up on when it is too large", async () => {
		const { fetch, cancelled } = endlessServer(200);

		await expect(listServerModels(SERVER, { fetch })).rejects.toThrow(/didn't return a list/);

		expect(cancelled).toHaveBeenCalledOnce();
	});

	it("is read whole when it arrives in pieces", async () => {
		const bytes = new TextEncoder().encode('{"data":[{"id":"modèle"}]}');
		const body = new ReadableStream({
			start(controller) {
				for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
				controller.close();
			},
		});

		await expect(
			listServerModels(SERVER, { fetch: async () => new Response(body) }),
		).resolves.toEqual([{ id: "modèle" }]);
	});

	it("refuses to send credentials to another origin", async () => {
		const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response("{}"));
		await expect(
			requestServer("https://other.example/v1/models", SERVER, { fetch }),
		).rejects.toThrow(/another origin/);
		expect(fetch).not.toHaveBeenCalled();
	});
});
