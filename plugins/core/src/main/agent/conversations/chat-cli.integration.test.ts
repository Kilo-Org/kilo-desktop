import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";

import { createKiloClient } from "@kilocode/sdk/v2/client";
import { execa } from "execa";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { Chats, type PermissionRule, type ServerConnection } from "../../../contracts";
import { bootAgent, cleanUpAgents, eventually } from "../../../test/agent/boot";
import { FakeServer } from "../../../test/agent/fake-server";
import { getKiloCliArtifact } from "../cli-distribution/artifacts.js";
import type { KiloEvent } from "./activity";
import { createKiloChatClient } from "./kilo-chat-client";

const START_TIMEOUT_MS = 60_000;
const PASSWORD = "fork-test";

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

interface SyncPayload {
	readonly type?: string;
	readonly properties?: { readonly sessionID?: string };
	readonly syncEvent?: { readonly type?: string; readonly aggregateID?: string };
}

interface EventSubscription {
	/** Every `sync` copy of a message event the stream delivered. */
	readonly messageSyncs: SyncPayload[];
	/** Every chat any event on the stream was about. */
	readonly chatIds: Set<string>;
}

/**
 * What the fakes copy from the bundled CLI (FakeKiloChats and the chat tests'
 * FakeKiloServer): this guards upgrades that change the protocol.
 */
describe.skipIf(!kiloExecutable)("the bundled Kilo CLI's chat protocol", () => {
	let home: string;
	let project: string;
	let stopServer: (() => Promise<unknown>) | undefined;
	let connection: ServerConnection;
	let streams: AbortController;

	beforeEach(async () => {
		// The server reports real paths (macOS's /var is /private/var).
		home = await realpath(await mkdtemp(path.join(tmpdir(), "kilo-chat-fork-")));
		project = path.join(home, "project");
		await mkdir(project);
		streams = new AbortController();
		connection = await serve();
	}, START_TIMEOUT_MS);

	afterEach(async () => {
		await cleanUpAgents();
		streams.abort();
		await stopServer?.();
		await rm(home, { recursive: true, force: true });
	});

	async function serve(): Promise<ServerConnection> {
		const child = execa(kiloExecutable!, ["serve", "--hostname=127.0.0.1", "--port=0"], {
			cwd: project,
			reject: false,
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
				KILO_SERVER_PASSWORD: PASSWORD,
				KILO_TELEMETRY_LEVEL: "off",
				KILO_DISABLE_AUTOUPDATE: "true",
				KILO_DISABLE_MODELS_FETCH: "true",
				KILO_DISABLE_LSP_DOWNLOAD: "true",
				KILO_DISABLE_DEFAULT_PLUGINS: "true",
			},
		});
		stopServer = () => {
			child.kill();
			return child;
		};
		const baseUrl = await new Promise<string>((resolve, reject) => {
			const lines = createInterface({ input: child.stdout! });
			const timer = setTimeout(() => reject(new Error("kilo serve never listened")), 50_000);
			lines.on("line", (line) => {
				const url = /\bon\s+(https?:\/\/[^\s]+)/i.exec(line)?.[1];
				if (!url) return;
				clearTimeout(timer);
				lines.close();
				child.stdout?.resume();
				resolve(new URL(url).origin);
			});
			void child.then(() => reject(new Error("kilo serve exited before listening")));
		});
		return {
			baseUrl,
			username: "kilo",
			password: PASSWORD,
			version: "",
			globalDirectory: project,
			gatewayOrigin: "https://api.kilo.ai",
		};
	}

	function sdk() {
		return createKiloClient({
			baseUrl: connection.baseUrl,
			headers: { Authorization: `Basic ${Buffer.from(`kilo:${PASSWORD}`).toString("base64")}` },
		});
	}

	/** The global event stream, with or without the fork-sync skip header. */
	async function subscribe(skipForkSync: boolean): Promise<EventSubscription> {
		const subscription: EventSubscription = { messageSyncs: [], chatIds: new Set() };
		const response = await sdk().global.event({
			signal: streams.signal,
			...(skipForkSync ? { headers: { "x-kilo-sse-skip-fork-sync": "1" } } : {}),
		});
		void (async () => {
			try {
				for await (const event of response.stream as AsyncIterable<{ payload?: SyncPayload }>) {
					const payload = event.payload;
					const chatId = payload?.syncEvent?.aggregateID ?? payload?.properties?.sessionID;
					if (chatId) subscription.chatIds.add(chatId);
					if (payload?.type === "sync" && payload.syncEvent?.type?.startsWith("message.")) {
						subscription.messageSyncs.push(payload);
					}
				}
			} catch {
				// Aborted when the test ends.
			}
		})();
		return subscription;
	}

	/**
	 * Resolves once every subscription's server-side bus listener is attached,
	 * so nothing emitted after it is missed. `server.connected` cannot prove
	 * that: the CLI sends it ahead of the lazily subscribed bus stream, so
	 * events right after it can be dropped on a slow machine. A probe chat each
	 * stream reports can, and is retried until one lands after the listeners.
	 */
	async function untilLive(...subscriptions: EventSubscription[]): Promise<void> {
		const kilo = createKiloChatClient(connection);
		const probes: string[] = [];
		await expect
			.poll(
				async () => {
					const reported = probes.some((id) =>
						subscriptions.every(({ chatIds }) => chatIds.has(id)),
					);
					if (!reported) probes.push((await kilo.createChat(project, {})).id);
					return reported;
				},
				{ timeout: 10_000, interval: 250 },
			)
			.toBe(true);
	}

	async function sendWithoutReply(chatId: string, text: string): Promise<string> {
		const { data } = await sdk().session.prompt(
			{ sessionID: chatId, directory: project, noReply: true, parts: [{ type: "text", text }] },
			{ throwOnError: true },
		);
		return data.info.id;
	}

	async function messageTexts(chatId: string): Promise<string[]> {
		const { data } = await sdk().session.messages(
			{ sessionID: chatId, directory: project },
			{ throwOnError: true },
		);
		return data.flatMap(({ parts }) =>
			parts.flatMap((part) => (part.type === "text" ? [part.text] : [])),
		);
	}

	it("copies the messages before the fork point and the stamp, but not the rules", async () => {
		const kilo = createKiloChatClient(connection);
		const rules: PermissionRule[] = [
			{ permission: "external_directory", pattern: "/projects/lib", action: "allow" },
			{ permission: "bash", pattern: "*", action: "ask" },
		];
		const stamp = { "kilo-desktop": { workSessionId: "wses_1" } };
		const source = await kilo.createChat(project, { metadata: stamp, permission: rules });
		await sendWithoutReply(source.id, "Fix the login");
		const second = await sendWithoutReply(source.id, "Now the signup");
		const withHeader = await subscribe(true);
		const withoutHeader = await subscribe(false);
		await untilLive(withHeader, withoutHeader);

		const fork = await kilo.forkChat(project, source.id, second);

		expect(fork).toMatchObject({ parentId: null, directory: project, metadata: stamp });
		expect(fork.title).toMatch(/\(fork #1\)$/);
		expect(await messageTexts(fork.id)).toEqual(["Fix the login"]);
		expect(await kilo.getChatPermission(project, source.id)).toEqual(rules);
		expect(await kilo.getChatPermission(project, fork.id)).toEqual([]);

		await kilo.updateChat(project, fork.id, { permission: rules });
		expect(await kilo.getChatPermission(project, fork.id)).toEqual(rules);

		await expect
			.poll(() => withoutHeader.messageSyncs.length, { timeout: 10_000 })
			.toBeGreaterThan(0);
		expect(withHeader.messageSyncs).toEqual([]);
	});

	it("keeps a fork's hidden note as a synthetic part that starts no turn", async () => {
		const kilo = createKiloChatClient(connection);
		const source = await kilo.createChat(project, {});
		await sendWithoutReply(source.id, "Fix the login");
		const second = await sendWithoutReply(source.id, "Now the signup");
		const fork = await kilo.forkChat(project, source.id, second);

		await kilo.recordForkHandoff(project, fork.id);

		await expect.poll(async () => (await messages(fork.id)).length, { timeout: 10_000 }).toBe(2);
		const [, note] = await messages(fork.id);
		expect(note?.info.role).toBe("user");
		expect(note?.parts).toEqual([
			expect.objectContaining({
				type: "text",
				synthetic: true,
				text: expect.stringContaining(`Use this as the current working directory: ${project}`),
			}),
		]);
		expect((await messages(fork.id)).some(({ info }) => info.role === "assistant")).toBe(false);
		await expect
			.poll(async () => (await kilo.statuses(project))[fork.id]?.type ?? "idle")
			.toBe("idle");
	});

	it("reports a scheduled wakeup on the global stream and only in its directory snapshot", async () => {
		const chunks = [
			{
				role: "assistant",
				tool_calls: [
					{
						index: 0,
						id: "call_wakeup",
						type: "function",
						function: {
							name: "schedule_wakeup",
							arguments: JSON.stringify({ delay: "1h", prompt: "Check the result" }),
						},
					},
				],
			},
			{ role: "assistant", content: "Scheduled." },
		];
		const gateway = createServer(async (request, response) => {
			const received: Buffer[] = [];
			for await (const used of request) received.push(used as Buffer);
			const body = JSON.parse(Buffer.concat(received).toString()) as {
				messages: { role: string }[];
				tools?: { function: { name: string } }[];
			};
			const schedule =
				body.tools?.some(({ function: tool }) => tool.name === "schedule_wakeup") &&
				!body.messages.some(({ role }) => role === "tool");
			const delta = chunks[schedule ? 0 : 1];
			response.setHeader("Content-Type", "text/event-stream");
			for (const choice of [
				{ index: 0, delta, finish_reason: null },
				{ index: 0, delta: {}, finish_reason: schedule ? "tool_calls" : "stop" },
			]) {
				response.write(
					`data: ${JSON.stringify({ id: "chatcmpl-1", object: "chat.completion.chunk", model: "test", choices: [choice] })}\n\n`,
				);
			}
			response.end("data: [DONE]\n\n");
		});
		await new Promise<void>((resolve) => gateway.listen(0, "127.0.0.1", resolve));
		try {
			const directory = path.join(home, "wakeup-project");
			const baseURL = `http://127.0.0.1:${(gateway.address() as AddressInfo).port}/v1`;
			await mkdir(directory);
			await writeFile(
				path.join(directory, "kilo.json"),
				JSON.stringify({
					model: "test/test",
					small_model: "test/test",
					enabled_providers: ["test"],
					lsp: false,
					provider: {
						test: {
							name: "Test",
							npm: "@ai-sdk/openai-compatible",
							options: { baseURL, apiKey: "test" },
							models: {
								test: { name: "Test", tool_call: true, limit: { context: 50_000, output: 5_000 } },
							},
						},
					},
				}),
			);
			const auth: (string | null)[] = [];
			const kilo = createKiloChatClient(connection, (input, init) => {
				const request = new Request(input, init);
				auth.push(request.headers.get("authorization"));
				return fetch(request);
			});
			const chatIds = new Set<string>();
			const wakeups: KiloEvent[] = [];
			void (async () => {
				for await (const event of kilo.events(streams.signal)) {
					if (event.type === "session.wakeup") wakeups.push(event);
					const id =
						event.properties.sessionID ??
						(event.properties.info as { id?: unknown } | undefined)?.id;
					if (typeof id === "string") chatIds.add(id);
				}
			})();
			await untilLive({ chatIds, messageSyncs: [] });
			const chat = await kilo.createChat(directory, {
				title: "Wakeup from the CLI",
				permission: [{ permission: "schedule_wakeup", pattern: "*", action: "allow" }],
			});
			await kilo.prompt(directory, chat.id, {
				model: { providerID: "test", modelID: "test" },
				parts: [{ type: "text", text: "Schedule the test wakeup" }],
			});
			const properties = { sessionID: chat.id, pending: 1 };
			await expect
				.poll(() => wakeups, { timeout: 10_000 })
				.toContainEqual({
					type: "session.wakeup",
					directory,
					properties,
				});
			await expect(kilo.wakeups(directory, streams.signal)).resolves.toEqual([properties]);
			await expect(kilo.wakeups(project, streams.signal)).resolves.toEqual([]);
			expect(auth).toEqual(
				Array(2).fill(`Basic ${Buffer.from(`kilo:${PASSWORD}`).toString("base64")}`),
			);
		} finally {
			gateway.closeAllConnections();
			await new Promise<void>((resolve) => gateway.close(() => resolve()));
		}
	});

	it("does not start an overdue cron when refreshing a cold historical Desktop chat", async () => {
		const gateway = createServer((request, response) => {
			request.resume();
			response.writeHead(200, { "Content-Type": "text/event-stream" });
			response.end(
				'data: {"id":"done","object":"chat.completion.chunk","model":"test","choices":[{"index":0,"delta":{"role":"assistant","content":"Ran the job."},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
			);
		});
		await new Promise<void>((resolve) => gateway.listen(0, "127.0.0.1", resolve));
		try {
			const directory = path.join(home, "historical-project");
			await mkdir(directory);
			await writeFile(
				path.join(directory, "kilo.json"),
				JSON.stringify({
					model: "test/test",
					small_model: "test/test",
					enabled_providers: ["test"],
					lsp: false,
					provider: {
						test: {
							npm: "@ai-sdk/openai-compatible",
							options: {
								baseURL: `http://127.0.0.1:${(gateway.address() as AddressInfo).port}/v1`,
								apiKey: "test",
							},
							models: { test: { name: "Test", limit: { context: 50_000, output: 5_000 } } },
						},
					},
				}),
			);
			const chat = await createKiloChatClient(connection).createChat(directory, {
				metadata: { "kilo-desktop": { workSessionId: "wses_historical" } },
			});
			await stopServer?.();
			// Seed the pinned CLI's storage while stopped, so the task is overdue on restart
			// without waiting for a timer or opening the project on the new server.
			const cronDirectory = path.join(home, "data", "kilo", "storage", "cron", chat.id);
			const id = "wku_000000000000test";
			const record = path.join(cronDirectory, `${id}.json`);
			const now = Date.now();
			const cron = JSON.stringify({
				id,
				sessionID: chat.id,
				directory,
				prompt: "Run the historical cron",
				schedule: "10s",
				recurring: false,
				dueAt: now - 1_000,
				expiresAt: now + 60_000,
				created: now - 11_000,
			});
			await mkdir(cronDirectory, { recursive: true });
			await writeFile(record, cron);
			connection = await serve();
			const { kernel } = await bootAgent({
				agent: {
					createServer: (input) =>
						new (class extends FakeServer {
							override async ensureRunning() {
								await super.ensureRunning();
								return connection;
							}
						})(input),
					createChatClient: createKiloChatClient,
				},
			});
			const chats = kernel.kernelSdk.domainObjects.get(Chats)!;
			await eventually(() => {
				expect(chats.getState().connected).toBe(true);
				expect(chats.getState().chats[chat.id]?.directory).toBe(directory);
			});
			await expect(readFile(record, "utf8")).resolves.toBe(cron);

			await expect(chats.methods.refreshPendingWakeups(undefined)).resolves.toBe(true);
			await expect(readFile(record, "utf8")).resolves.toBe(cron);

			// Positive control: opening that instance really does claim the task and resume the chat.
			await createKiloChatClient(connection).statuses(directory);
			await expect(readFile(record)).rejects.toMatchObject({ code: "ENOENT" });
			await expect
				.poll(async () => {
					const { data } = await sdk().session.messages(
						{ directory, sessionID: chat.id },
						{ throwOnError: true },
					);
					return data.flatMap(({ parts }) =>
						parts.flatMap((part) => (part.type === "text" ? [part.text] : [])),
					);
				})
				.toContain("Ran the job.");
		} finally {
			gateway.closeAllConnections();
			await new Promise<void>((resolve) => gateway.close(() => resolve()));
		}
	});

	async function messages(chatId: string) {
		const { data } = await sdk().session.messages(
			{ sessionID: chatId, directory: project },
			{ throwOnError: true },
		);
		return data;
	}
});
