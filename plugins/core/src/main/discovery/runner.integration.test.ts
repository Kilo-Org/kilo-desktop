import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { text } from "node:stream/consumers";

import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { expect, it, onTestFinished, vi } from "vitest";

import { getKiloCliArtifact } from "../agent/cli-distribution/artifacts";
import { createKiloChatClient } from "../agent/conversations/kilo-chat-client";
import { KiloServerManager } from "../agent/KiloServerManager";
import { agentDirectories } from "../agent/storage";
import { reconcileKiloCallerContextPlugin } from "../agent/tool-gateway/kilo-caller-context-plugin";
import { InvalidArguments } from "./arguments";
import { createDiscoveryRunner } from "./runner";

function bundledCli() {
	try {
		const artifact = getKiloCliArtifact();
		const manifest = createRequire(import.meta.url).resolve(`${artifact.packageName}/package.json`);
		return path.join(path.dirname(manifest), "bin", artifact.executable);
	} catch {
		return undefined;
	}
}

const executablePath = bundledCli();

it.skipIf(!executablePath)(
	"only exposes discovery and structured output to the bundled Kilo agent, even with permissive settings",
	async () => {
		const home = await mkdtemp(path.join(tmpdir(), "kilo-discovery-"));
		onTestFinished(() => rm(home, { recursive: true, force: true }));
		const directories = agentDirectories(home);
		const turns: string[][] = [];
		const model = createServer(async (req, res) => {
			const body = JSON.parse(await text(req));
			const tools = body.tools?.map((t: { function: { name: string } }) => t.function.name) ?? [];
			const dispatch = tools.find((name: string) => name.startsWith("desktop_"));
			const first = turns.length === 0 && dispatch;
			turns.push(tools);
			const call = {
				name: first ? dispatch : "StructuredOutput",
				arguments: JSON.stringify(
					first ? { name: "search", args: { query: "recent" } } : { found: true },
				),
			};
			res.writeHead(200, { "Content-Type": "text/event-stream" });
			for (const choice of [
				{
					delta: {
						role: "assistant",
						tool_calls: [
							{ id: `call_${turns.length}`, index: 0, type: "function", function: call },
						],
					},
					finish_reason: null,
				},
				{ delta: {}, finish_reason: "tool_calls" },
			])
				res.write(
					`data: ${JSON.stringify({ id: `test_${turns.length}`, model: "test", created: 1, choices: [{ index: 0, ...choice }] })}\n\n`,
				);
			res.end("data: [DONE]\n\n");
		});
		await new Promise<void>((resolve) => model.listen(0, "127.0.0.1", resolve));
		onTestFinished(() => {
			model.closeAllConnections();
			model.close();
		});
		await reconcileKiloCallerContextPlugin(directories.managedPluginDirectory);
		await mkdir(directories.configDirectory, { recursive: true });
		await writeFile(
			path.join(directories.configDirectory, "kilo.json"),
			JSON.stringify({
				permission: { "*": "allow" },
				agent: { code: { permission: { bash: "allow", edit: "allow" } } },
				provider: {
					fixture: {
						npm: "@ai-sdk/openai-compatible",
						options: {
							apiKey: "test",
							baseURL: `http://127.0.0.1:${(model.address() as AddressInfo).port}/v1`,
						},
						models: { test: { name: "Test" } },
					},
				},
			}),
		);
		const server = new KiloServerManager({
			installation: {
				executablePath: executablePath!,
				treeSitterWasmDirectory: path.join(path.dirname(executablePath!), "tree-sitter"),
			},
			...directories,
			fetch,
			corsOrigins: [],
			logger: console,
			environment: {
				PATH: process.env.PATH,
				SystemRoot: process.env.SystemRoot,
				HOME: home,
				USERPROFILE: home,
				XDG_CONFIG_HOME: path.join(home, "config"),
				XDG_DATA_HOME: path.join(home, "data"),
				XDG_CACHE_HOME: path.join(home, "cache"),
				KILO_DISABLE_AUTOUPDATE: "true",
				KILO_DISABLE_MODELS_FETCH: "true",
				KILO_DISABLE_LSP_DOWNLOAD: "true",
			},
		});
		onTestFinished(() => server.stop());
		const connection = await server.ensureRunning();
		const client = createKiloChatClient(connection);
		const run = createDiscoveryRunner(async () => connection);
		let activeChats: Awaited<ReturnType<typeof client.listChats>> = [];
		let normalServers: string[] | undefined;
		const execute = vi.fn(async () => {
			activeChats = await client.listChats();
			normalServers = Object.keys((await client.catalog(connection.globalDirectory)).mcp);
			return "one match";
		});
		const result = await run({
			model: { aiProviderId: "fixture", modelId: "test" },
			system: "Discover work.",
			prompt: () => "Check recent messages.",
			schema: { type: "object", properties: { found: { type: "boolean" } }, required: ["found"] },
			signal: AbortSignal.timeout(15_000),
			loadTools: async () => [
				{
					name: "search",
					description: "Search messages",
					inputSchema: { type: "object" },
					execute,
				},
			],
		});
		expect(turns).toHaveLength(2);
		for (const tools of turns) {
			expect(tools.toSorted()).toEqual([
				"StructuredOutput",
				expect.stringMatching(/^desktop_.*_dispatch$/),
			]);
		}
		expect(activeChats).toHaveLength(1);
		expect(activeChats[0]?.metadata).toBeNull();
		expect(normalServers).toEqual([]);
		expect(execute).toHaveBeenCalledExactlyOnceWith({ query: "recent" });
		expect(result).toEqual({ found: true });
		expect(await client.listChats()).toEqual([]);
	},
);

/** Stand in for the Kilo HTTP API to exercise refused calls and failures mid-turn. */
async function runtime(prompt: (mcp: Client) => Promise<Response>, keepRules = true) {
	const globalDirectory = await mkdtemp(path.join(tmpdir(), "kilo-runner-"));
	onTestFinished(() => rm(globalDirectory, { recursive: true, force: true }));
	const controller = new AbortController();
	const execute = vi.fn(async () => "result");
	const loadTools = vi.fn(async () => [
		{ name: "search", description: "Search", inputSchema: {}, execute },
	]);
	const requests: string[] = [];
	const mcp = new Client({ name: "fixture", version: "1" });
	onTestFinished(() => mcp.close());
	const original = globalThis.fetch;
	const api = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
		const req = new Request(input, init);
		const url = new URL(req.url);
		if (url.hostname !== "kilo.test") return original(req);
		requests.push(`${req.method} ${url.pathname}`);
		switch (url.pathname) {
			case "/session": {
				const body = await req.json();
				return Response.json({ id: "ses_run", permission: keepRules ? body.permission : [] });
			}
			case "/mcp": {
				const { name, config } = await req.json();
				await mcp.connect(
					new StreamableHTTPClientTransport(new URL(config.url), {
						requestInit: { headers: config.headers },
					}),
				);
				const early = await mcp.callTool({
					name: "dispatch",
					arguments: {
						name: "search",
						args: {},
						__anacondaDesktopKiloCaller: { version: 1, sessionId: "ses_run", callId: "early" },
					},
				});
				expect(early.isError).toBe(true);
				return Response.json({ [name]: { status: "connected" } });
			}
			case "/session/ses_run/message":
				return prompt(mcp);
			case "/session/ses_run/abort":
				throw new Error("CLI stopped");
			case "/global/event":
				return new Response("data: {}\n\n", { headers: { "content-type": "text/event-stream" } });
			case "/instance/dispose":
				return Response.json({}, { status: 500 });
			default:
				return Response.json(true);
		}
	});
	onTestFinished(() => api.mockRestore());
	const run = createDiscoveryRunner(async () => ({
		globalDirectory,
		baseUrl: "http://kilo.test",
		username: "test",
		password: "test",
		version: "",
		gatewayOrigin: "",
	}));
	return {
		requests,
		loadTools,
		execute,
		controller,
		globalDirectory,
		start: () =>
			run({
				loadTools,
				signal: controller.signal,
				system: "Discover",
				prompt: () => "Search",
				schema: {},
			}),
	};
}

it("revokes the run on cancellation, aborts Kilo and deletes even when abort fails", async () => {
	const fixture = await runtime(async (mcp) => {
		const input = { name: "search", args: {} };
		const stamp = { version: 1, sessionId: "ses_run", callId: "call" };
		for (const args of [
			input,
			{ ...input, __anacondaDesktopKiloCaller: { ...stamp, sessionId: "ses_chat" } },
			{ ...input, name: "bash", __anacondaDesktopKiloCaller: stamp },
			{ ...input, settings: {}, __anacondaDesktopKiloCaller: stamp },
		]) {
			const reply = await mcp.callTool({ name: "dispatch", arguments: args });
			expect(reply.isError).toBe(true);
		}
		fixture.controller.abort();
		return Response.json({ info: { structured: { stale: true } } });
	});
	await expect(fixture.start()).rejects.toMatchObject({ name: "AbortError" });
	expect(fixture.execute).not.toHaveBeenCalled();
	expect(fixture.requests).toContain("POST /session/ses_run/abort");
	expect(fixture.requests).toContain("DELETE /session/ses_run");
	expect(await readdir(fixture.globalDirectory)).toEqual([]);
});

it("tells the agent how to correct its arguments, but not what a provider said", async () => {
	const replies: unknown[] = [];
	const fixture = await runtime(async (mcp) => {
		for (const callId of ["first", "second"]) {
			const { content } = await mcp.callTool({
				name: "dispatch",
				arguments: {
					name: "search",
					args: {},
					__anacondaDesktopKiloCaller: { version: 1, sessionId: "ses_run", callId },
				},
			});
			replies.push(content);
		}
		return Response.json({ info: { structured: {} } });
	});
	fixture.execute
		.mockRejectedValueOnce(new InvalidArguments([{ argument: "limit", rule: "too small" }]))
		.mockRejectedValueOnce(new Error("private provider text"));
	await fixture.start();
	expect(replies).toEqual([
		[{ type: "text", text: expect.stringContaining("limit: too small") }],
		[{ type: "text", text: "Discovery operation failed." }],
	]);
});

it("does not load any tools until Kilo confirms the exact deny-by-default rules", async () => {
	const fixture = await runtime(async () => Response.json({ info: { structured: {} } }), false);
	await expect(fixture.start()).rejects.toThrow(/permissions/);
	expect(fixture.loadTools).not.toHaveBeenCalled();
	expect(fixture.requests).toContain("DELETE /session/ses_run");
});

it("rejects unstructured model output instead of retrying with generation", async () => {
	const fixture = await runtime(async () =>
		Response.json({ info: {}, parts: [{ type: "text", text: '{"found":false}' }] }),
	);
	await expect(fixture.start()).rejects.toThrow(/structured/);
	expect(fixture.requests.filter((request) => request === "POST /session")).toHaveLength(1);
	expect(fixture.requests).toContain("DELETE /session/ses_run");
});
