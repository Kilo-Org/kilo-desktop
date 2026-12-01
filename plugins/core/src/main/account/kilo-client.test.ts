import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { afterEach, describe, expect, it } from "vitest";

import type { ServerConnection } from "../../contracts";
import { createKiloAccountClient } from "./kilo-client";

interface Seen {
	readonly method: string;
	readonly url: string;
	readonly authorization: string | undefined;
	readonly body: unknown;
}

let server: Server | undefined;

async function listen(seen: Seen[], authorizeBody: unknown): Promise<ServerConnection> {
	server = createServer(async (request: IncomingMessage, response) => {
		const chunks: Buffer[] = [];
		for await (const chunk of request) chunks.push(chunk as Buffer);
		const text = Buffer.concat(chunks).toString("utf8");
		seen.push({
			method: request.method ?? "",
			url: request.url ?? "",
			authorization: request.headers.authorization,
			body: text === "" ? undefined : JSON.parse(text),
		});
		response.setHeader("content-type", "application/json");
		const path = (request.url ?? "").split("?")[0];
		if (path === "/provider/kilo/oauth/authorize") response.end(JSON.stringify(authorizeBody));
		else if (path === "/provider/kilo/oauth/callback") response.end("true");
		else if (path === "/provider/kilo/oauth" && request.method === "DELETE") response.end("true");
		else {
			response.statusCode = 404;
			response.end(JSON.stringify({ message: "not found" }));
		}
	});
	await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
	const address = server.address() as AddressInfo;
	return {
		baseUrl: `http://127.0.0.1:${address.port}`,
		username: "kilo",
		password: "server-password",
		version: "7.8.40",
		globalDirectory: "/home",
	};
}

afterEach(() => {
	server?.close();
	server = undefined;
});

describe("the Kilo account client's managed attempt bridge", () => {
	it("returns no attempt id when the server does not send one", async () => {
		const seen: Seen[] = [];
		const client = createKiloAccountClient(
			await listen(seen, {
				url: "https://app.kilo.ai/device",
				method: "auto",
				instructions: "code: ABCD-1234",
			}),
		);

		await expect(client.authorize()).resolves.toEqual({
			url: "https://app.kilo.ai/device",
			instructions: "code: ABCD-1234",
		});
	});

	it("returns the attempt id the server sends and ignores a non-string one", async () => {
		const seen: Seen[] = [];
		const client = createKiloAccountClient(
			await listen(seen, {
				url: "https://app.kilo.ai/device",
				method: "auto",
				instructions: "",
				attemptID: "attempt-1",
			}),
		);
		await expect(client.authorize()).resolves.toMatchObject({ attemptID: "attempt-1" });

		const other = createKiloAccountClient(
			await listen([], {
				url: "https://app.kilo.ai/device",
				method: "auto",
				instructions: "",
				attemptID: 7,
			}),
		);
		await expect(other.authorize()).resolves.not.toHaveProperty("attemptID");
	});

	it("echoes the attempt id in the callback body and never in a legacy callback", async () => {
		const seen: Seen[] = [];
		const connection = await listen(seen, {
			url: "https://app.kilo.ai/device",
			method: "auto",
			instructions: "",
			attemptID: "attempt-2",
		});
		const client = createKiloAccountClient(connection);
		const { attemptID } = await client.authorize();
		await client.callback(new AbortController().signal, attemptID);
		await client.callback(new AbortController().signal);

		const callbacks = seen.filter((entry) => entry.url.startsWith("/provider/kilo/oauth/callback"));
		expect(callbacks).toHaveLength(2);
		expect(callbacks[0]?.body).toEqual({ method: 0, attemptID: "attempt-2" });
		expect(callbacks[1]?.body).toEqual({ method: 0 });
		expect(callbacks.every((entry) => entry.authorization?.startsWith("Basic "))).toBe(true);
	});

	it("cancels a managed attempt with DELETE and the attempt id", async () => {
		const seen: Seen[] = [];
		const client = createKiloAccountClient(await listen(seen, {}));

		await client.cancel("attempt-3");

		expect(seen).toContainEqual(
			expect.objectContaining({
				method: "DELETE",
				url: "/provider/kilo/oauth?attemptID=attempt-3",
				authorization: expect.stringMatching(/^Basic /),
			}),
		);
	});

	it("reports a failed cancel instead of pretending the attempt ended", async () => {
		const seen: Seen[] = [];
		const connection = await listen(seen, {});
		const client = createKiloAccountClient({ ...connection, baseUrl: "http://127.0.0.1:1" });

		await expect(client.cancel("attempt-4")).rejects.toThrow();
	});
});
