import { existsSync } from "node:fs";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

import { execa } from "execa";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";

import {
	echoTool,
	FakeToolSource,
	toolContribution,
	type RecordedCall,
} from "../../test/agent/tool-source.js";
import { getKiloCliArtifact } from "./cli-distribution/artifacts.js";
import { kiloInlineConfigContent } from "./kilo-inline-config.js";
import { reconcileKiloSmallContextPlugin } from "./kilo-small-context-plugin.js";
import { listManagedKiloPluginFiles } from "./managed-kilo-plugins.js";
import { reconcileKiloCallerContextPlugin } from "./tool-gateway/kilo-caller-context-plugin.js";
import { KiloToolEndpoint } from "./tool-gateway/kilo-tool-endpoint.js";
import { ToolCatalog } from "./tool-gateway/tool-catalog.js";

const KILO_TIMEOUT_MS = 90_000;
const EXTRAS = [
	"board_post",
	"board_read",
	"cancel_wakeup",
	"cron_create",
	"cron_delete",
	"cron_list",
	"kilo_local_recall",
	"schedule_wakeup",
];
const DESKTOP_TOOL = "desktop_terminal_read";

function bundledKiloExecutable(): string | undefined {
	try {
		const artifact = getKiloCliArtifact();
		const packageJson = createRequire(import.meta.url).resolve(
			`${artifact.packageName}/package.json`,
		);
		const executable = path.join(path.dirname(packageJson), "bin", artifact.executable);
		return existsSync(executable) ? executable : undefined;
	} catch {
		return undefined;
	}
}

const kiloExecutable = bundledKiloExecutable();

interface ChatRequest {
	readonly messages: readonly { readonly role: string; readonly content: unknown }[];
	readonly tools?: readonly { readonly function: { readonly name: string } }[];
}

const toolNames = (request: ChatRequest) => (request.tools ?? []).map((tool) => tool.function.name);

/** An OpenAI-compatible model that calls `DESKTOP_TOOL` once, then says it is done. */
async function startModel(requests: ChatRequest[]): Promise<Server> {
	const server = createServer((request, response) => {
		const chunks: Buffer[] = [];
		request.on("data", (chunk: Buffer) => chunks.push(chunk));
		request.on("end", () => {
			const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as ChatRequest;
			requests.push(body);
			const callTool =
				toolNames(body).includes(DESKTOP_TOOL) &&
				!body.messages.some(({ role }) => role === "tool");
			const delta = callTool
				? {
						role: "assistant",
						tool_calls: [
							{
								index: 0,
								id: "call_1",
								type: "function",
								function: { name: DESKTOP_TOOL, arguments: '{"text":"hi"}' },
							},
						],
					}
				: { role: "assistant", content: "Done." };
			const event = (choice: object) =>
				`data: ${JSON.stringify({
					id: "reply",
					object: "chat.completion.chunk",
					created: 1,
					model: "model",
					choices: [{ index: 0, ...choice }],
				})}\n\n`;
			response.writeHead(200, { "content-type": "text/event-stream" });
			response.end(
				event({ delta, finish_reason: null }) +
					event({ delta: {}, finish_reason: callTool ? "tool_calls" : "stop" }) +
					"data: [DONE]\n\n",
			);
		});
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	return server;
}

/** What the bundled CLI really sends a model, with Desktop's Kilo plugins and tools. */
describe.skipIf(!kiloExecutable)("the opening request of the bundled Kilo CLI", () => {
	let home: string;
	let project: string;
	let model: Server;
	let endpoint: KiloToolEndpoint;
	let requests: ChatRequest[];
	let calls: RecordedCall[];

	beforeEach(async () => {
		home = await realpath(await mkdtemp(path.join(tmpdir(), "kilo-opening-request-")));
		project = path.join(home, "project");
		await mkdir(project);
		requests = [];
		calls = [];
		model = await startModel(requests);
		endpoint = new KiloToolEndpoint({
			catalog: new ToolCatalog(
				new FakeToolSource([
					toolContribution("kilo.terminal/read", echoTool(calls, z.object({ text: z.string() }))),
				]),
			),
			policy: {
				isSignedIn: () => true,
				stampOfChat: () => ({ workSessionId: "wses_1", workspaceId: "ws_1" }),
			},
		});
	});

	afterEach(async () => {
		await endpoint.stop();
		model.closeAllConnections();
		await new Promise((resolve) => model.close(resolve));
		await rm(home, { recursive: true, force: true });
	});

	async function send(context: number) {
		const { url, token } = await endpoint.start();
		const configDirectory = path.join(home, ".config", "kilo");
		await mkdir(configDirectory, { recursive: true });
		await writeFile(
			path.join(configDirectory, "kilo.json"),
			JSON.stringify({
				provider: {
					local: {
						npm: "@ai-sdk/openai-compatible",
						name: "Local",
						options: {
							baseURL: `http://127.0.0.1:${String((model.address() as AddressInfo).port)}/v1`,
							apiKey: "test",
						},
						models: { model: { name: "Model", limit: { context, output: 4096 } } },
					},
				},
				mcp: {
					desktop: {
						type: "remote",
						url,
						oauth: false,
						headers: { Authorization: `Bearer ${token}` },
						enabled: true,
					},
				},
			}),
		);
		const plugins = path.join(home, "kilo-plugins");
		await reconcileKiloCallerContextPlugin(plugins);
		await reconcileKiloSmallContextPlugin(plugins);
		const result = await execa(kiloExecutable!, ["run", "--model", "local/model", "Read it"], {
			cwd: project,
			reject: false,
			stdin: "ignore",
			timeout: KILO_TIMEOUT_MS,
			extendEnv: false,
			env: {
				PATH: process.env.PATH,
				SystemRoot: process.env.SystemRoot,
				HOME: home,
				USERPROFILE: home,
				XDG_CONFIG_HOME: path.join(home, ".config"),
				XDG_DATA_HOME: path.join(home, "data"),
				XDG_STATE_HOME: path.join(home, "state"),
				XDG_CACHE_HOME: path.join(home, "cache"),
				KILO_DISABLE_AUTOUPDATE: "true",
				KILO_DISABLE_MODELS_FETCH: "true",
				KILO_DISABLE_LSP_DOWNLOAD: "true",
				KILO_CONFIG_CONTENT: kiloInlineConfigContent(
					await listManagedKiloPluginFiles(plugins),
					"https://api.kilo.ai",
				),
			},
		});
		const request = requests.find((candidate) => toolNames(candidate).includes("bash"));
		expect(request, result.stderr).toBeDefined();
		return {
			tools: toolNames(request!),
			prompt: JSON.stringify(request!.messages.filter(({ role }) => role === "system")),
		};
	}

	it("leaves out the extras for a 64K model, and keeps coding and Desktop's tools", async () => {
		const { tools, prompt } = await send(65_536);

		expect(tools.filter((tool) => EXTRAS.includes(tool))).toEqual([]);
		expect(tools).toEqual(
			expect.arrayContaining([
				...["bash", "background_process", "read", "edit", "write", "grep", "glob"],
				...["task", "todowrite", "webfetch", "skill", "goal", "goal_report"],
				DESKTOP_TOOL,
			]),
		);
		expect(prompt).not.toContain("persistent board");
	});

	it("sends a larger model every tool", async () => {
		const { tools, prompt } = await send(131_072);

		// Fails when a CLI upgrade renames one, which would quietly bring it back.
		expect(tools).toEqual(expect.arrayContaining(EXTRAS));
		expect(prompt).toContain("persistent board");
	});

	it("tells Desktop's tools which chat called them", async () => {
		await send(65_536);

		expect(calls).toEqual([
			{
				input: { text: "hi" },
				context: expect.objectContaining({
					chatId: expect.stringMatching(/^ses_/),
					callId: expect.any(String),
					workSessionId: "wses_1",
				}),
			},
		]);
	});
});
