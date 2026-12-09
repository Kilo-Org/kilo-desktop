import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FakeKiloServer } from "../../test/fake-kilo-server";
import { fetchAgentCatalogForConnection } from "./use-kilo-agent-catalog";

let server: FakeKiloServer;

beforeEach(() => {
	server = new FakeKiloServer();
	server.install();
});

afterEach(() => {
	vi.unstubAllGlobals();
});

const names = (catalog: { agents: readonly { name: string }[] }) =>
	catalog.agents.map((agent) => agent.name);

describe("fetchAgentCatalogForConnection", () => {
	it("refuses to read before Kilo is connected", async () => {
		await expect(fetchAgentCatalogForConnection(undefined, "/projects/app")).rejects.toThrow(
			/connected/,
		);
	});

	it("reads the agents and config of the given directory", async () => {
		await fetchAgentCatalogForConnection(server.connection, "/projects/app");

		expect(server.requestsTo("GET", "/agent").map((request) => request.directory)).toEqual([
			"/projects/app",
		]);
		expect(server.requestsTo("GET", "/config").map((request) => request.directory)).toEqual([
			"/projects/app",
		]);
	});

	it("lists a workspace's own agents only in that workspace", async () => {
		server.agentsByDirectory["/projects/app"] = [
			...server.agents,
			{ name: "reviewer", mode: "primary" },
		];

		const app = await fetchAgentCatalogForConnection(server.connection, "/projects/app");
		const other = await fetchAgentCatalogForConnection(server.connection, "/projects/other");

		expect(names(app)).toContain("reviewer");
		expect(names(other)).not.toContain("reviewer");
	});

	it("takes the workspace's default_agent when it names a selectable agent", async () => {
		server.configByDirectory["/projects/app"] = { default_agent: "plan" };

		const app = await fetchAgentCatalogForConnection(server.connection, "/projects/app");
		const other = await fetchAgentCatalogForConnection(server.connection, "/projects/other");

		expect(app.defaultAgent).toBe("plan");
		expect(other.defaultAgent).toBe("code");
	});

	it("still lists the agents when the config can't be read", async () => {
		const passThrough = globalThis.fetch;
		vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
			const request = input instanceof Request ? input : new Request(input, init);
			if (new URL(request.url).pathname === "/config") {
				return new Response(JSON.stringify({ message: "broken" }), { status: 500 });
			}
			return passThrough(input, init);
		});

		const catalog = await fetchAgentCatalogForConnection(server.connection, "/projects/app");

		expect(names(catalog)).toEqual(["code", "plan", "ask", "debug"]);
		expect(catalog.defaultAgent).toBe("code");
	});
});
