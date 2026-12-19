import { afterEach, expect, it, vi } from "vitest";

import { MessageAction } from "../../contracts";
import { createMessageActionMcp } from "./message-action-mcp";

afterEach(() => {
	vi.unstubAllGlobals();
});

it("binds actions to connected, declared global endpoints and tools, not server names", async () => {
	const url = "https://docs.example.org/mcp";
	const remote = {
		type: "remote",
		url: "https://DOCS.EXAMPLE.ORG:443/mcp/",
		headers: { Authorization: "private" },
	};
	const servers = {
		custom: { ...remote },
		pages: { ...remote, url: "https://other.example.org/mcp" },
		offline: remote,
		disabled: { ...remote, enabled: false },
		local: { type: "local", command: ["node", "server.js"] },
		plaintext: { type: "remote", url: "http://docs.example.org/mcp" },
		credentialed: { type: "remote", url: "https://user:pass@docs.example.org/mcp" },
		deleted: null,
	};
	const statuses: Record<string, { status: string }> = {
		custom: { status: "connected" },
		pages: { status: "connected" },
		offline: { status: "needs_auth" },
		disabled: { status: "connected" },
		local: { status: "connected" },
		plaintext: { status: "connected" },
		credentialed: { status: "connected" },
	};
	const writes: unknown[] = [];
	vi.stubGlobal("fetch", async (request: Request) => {
		const target = new URL(request.url);
		expect(target.searchParams.get("directory") ?? request.headers.get("x-kilo-directory")).toBe(
			"global",
		);
		switch (target.pathname) {
			case "/config":
				return Response.json({ mcp: servers });
			case "/mcp":
				return Response.json(statuses);
			case "/experimental/mcp/call-tool":
				writes.push(await request.json());
				return Response.json({ content: [] });
			default:
				throw new Error("Unexpected request");
		}
	});
	const mcp = createMessageActionMcp(
		{
			baseUrl: "http://localhost:4096",
			username: "kilo",
			password: "test",
			version: "test",
			globalDirectory: "global",
			gatewayOrigin: "https://example.org",
		},
		{ urls: [url, "http://docs.example.org/mcp"], tools: ["create_page"] },
	);
	const destination = { id: "custom", url };
	expect(await mcp.destinations()).toEqual([destination]);
	await mcp.call(destination, "create_page", { title: "One" });
	await expect(mcp.call(destination, "delete_page", {})).rejects.toThrow();
	statuses.custom = { status: "needs_auth" };
	await expect(mcp.call(destination, "create_page", {})).rejects.toThrow();
	statuses.custom = { status: "connected" };
	servers.custom.url = servers.pages.url;
	await expect(mcp.call(destination, "create_page", {})).rejects.toThrow();
	expect(writes).toEqual([{ server: "custom", name: "create_page", arguments: { title: "One" } }]);
});

it.each([
	{ title: "   " },
	{ title: "Publish", mcp: { urls: [], tools: ["create_page"] } },
	{ title: "Publish", mcp: { urls: ["https://docs.example.org/mcp"], tools: [] } },
	{ title: "Publish", mcp: { urls: ["http://docs.example.org/mcp"], tools: ["create_page"] } },
	{
		title: "Publish",
		mcp: { urls: ["https://user:pass@docs.example.org/mcp"], tools: ["create_page"] },
	},
	{
		title: "Publish",
		mcp: { urls: ["https://docs.example.org/mcp?foo=bar"], tools: ["create_page"] },
	},
])("rejects invalid message-action metadata: %j", (metadata) => {
	expect(MessageAction.metadata.safeParse(metadata).success).toBe(false);
});
