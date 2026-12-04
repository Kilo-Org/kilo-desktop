import { mkdir, realpath, writeFile } from "node:fs/promises";
import path from "node:path";

import { OpenCode } from "@kilocode/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
	kilo2Executable,
	STAND_IN_MODEL,
	standInProviderConfig,
	startKilo2,
	startStandInModel,
	type Kilo2,
	type StandInModel,
	type StandInRequest,
} from "../../testing";
import {
	echoTool,
	FakeToolSource,
	toolContribution,
	type RecordedCall,
} from "../../test/agent/tool-source";
import { reconcileChatSystemPlugin } from "./conversations/chat-system-plugin";
import { promptMetadata } from "./conversations/index";
import { KiloToolEndpoint } from "./tool-gateway/kilo-tool-endpoint";
import { reconcileKiloCallerContextPlugin } from "./tool-gateway/kilo-caller-context-plugin";
import { ToolCatalog } from "./tool-gateway/tool-catalog";
import { reconcileWebMcpRelayConfig } from "./webmcp-relay-config";

/**
 * Desktop's own Kilo server plugins and its `desktop` MCP entry on the bundled
 * kilo2, with a stand-in model: the chat system prompt plugin feeds a
 * prompt's system text to the model, the relay's tools reach the model
 * through Code Mode (`tools.desktop.<tool>` inside `execute`), and the
 * caller-context plugin tells the tool gateway which chat and call ran them.
 */
describe.skipIf(!kilo2Executable)("Desktop's managed Kilo plugins on kilo2", () => {
	const cleanups: (() => Promise<void> | void)[] = [];
	afterEach(async () => {
		for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
	});

	async function start(
		reply: Parameters<typeof startStandInModel>[0],
		permissions?: readonly { action: string; resource: string; effect: "allow" | "ask" | "deny" }[],
	) {
		const calls: RecordedCall[] = [];
		const source = new FakeToolSource();
		source.set([toolContribution("kilo.notes/echo", echoTool(calls))]);
		const catalog = new ToolCatalog(source);
		cleanups.push(() => catalog.dispose());
		const endpoint = new KiloToolEndpoint({
			catalog,
			policy: {
				isSignedIn: () => true,
				stampOfChat: () => ({ workSessionId: "wses_1", workspaceId: "w1" }),
			},
		});
		cleanups.push(() => endpoint.stop());
		const connection = await endpoint.start();
		const model: StandInModel = await startStandInModel(reply);
		cleanups.push(() => model.stop());
		const kilo: Kilo2 = await startKilo2({
			webMcpEndpoint: () => connection,
			before: async (home) => {
				const runtime = path.join(home, "runtime");
				const configDirectory = path.join(runtime, "config", "kilo2");
				await writeFile(
					path.join(configDirectory, "kilo2.jsonc"),
					JSON.stringify(standInProviderConfig(model.baseURL)),
				);
				await reconcileWebMcpRelayConfig({ configDirectory, enabled: true });
				await reconcileKiloCallerContextPlugin(path.join(runtime, "kilo-plugins"));
				await reconcileChatSystemPlugin(path.join(runtime, "kilo-plugins"));
			},
		});
		cleanups.push(() => kilo.stop());
		const client = OpenCode.make({
			baseUrl: kilo.connection.baseUrl,
			headers: {
				authorization: `Basic ${btoa(`${kilo.connection.username}:${kilo.connection.password}`)}`,
			},
		});
		const project = path.join(await realpath(kilo.home), "project");
		await mkdir(project);
		const location = { directory: project };
		await vi.waitFor(
			async () =>
				expect((await client.plugin.list({ location })).data.map((plugin) => plugin.id)).toEqual(
					expect.arrayContaining([
						"anaconda-desktop-caller-context",
						"anaconda-desktop-chat-system",
					]),
				),
			{ timeout: 20_000 },
		);
		const session = await client.session.create({
			location,
			model: STAND_IN_MODEL,
			...(permissions ? { permissions: [...permissions] } : {}),
		});
		return { client, session, model, calls };
	}

	/** Runs `script` in Code Mode's `execute` tool, then ends the turn once it has a result. */
	const scriptTurn = (script: string) => (request: StandInRequest) => {
		if (!request.tools?.length) return { text: ["Title"] };
		if (request.messages.some((message) => message.role === "tool")) return { text: ["Done."] };
		return { toolCalls: [{ id: "call_execute", name: "execute", arguments: { code: script } }] };
	};

	it("gives the model the prompt's system text", async () => {
		const { client, session, model } = await start(() => ({ text: ["Hello."] }));

		await client.session.prompt({
			sessionID: session.id,
			text: "Hi",
			metadata: promptMetadata("DESKTOP-WORKSPACE-CONTEXT") as never,
		});

		await vi.waitFor(
			() => expect(model.requests.some((request) => request.tools?.length)).toBe(true),
			{
				timeout: 20_000,
			},
		);
		const turn = model.requests.find((request) => request.tools?.length)!;
		const system = turn.messages.filter((message) => message.role === "system");
		expect(JSON.stringify(system)).toContain("DESKTOP-WORKSPACE-CONTEXT");
		const user = turn.messages.filter((message) => message.role === "user");
		expect(JSON.stringify(user)).not.toContain("DESKTOP-WORKSPACE-CONTEXT");
	});

	it("offers Desktop's tools through Code Mode and tells the gateway which chat ran each call", async () => {
		const { client, session, model, calls } = await start(
			scriptTurn(
				'await tools.desktop.notes_echo({ text: "one" }); return await tools.desktop.notes_echo({ text: "two" })',
			),
		);

		await client.session.prompt({ sessionID: session.id, text: "Echo twice" });

		await vi.waitFor(() => expect(calls).toHaveLength(2), { timeout: 20_000 });
		const turn = model.requests.find((request) => request.tools?.length)!;
		const offered = turn.tools!.map((tool) => tool.function?.name);
		expect(offered).toContain("execute");
		expect(offered).not.toContain("desktop_notes_echo");
		expect(JSON.stringify(turn.messages)).toContain("tools.desktop.notes_echo");
		expect(calls.map((call) => call.input)).toEqual([{ text: "one" }, { text: "two" }]);
		for (const call of calls) {
			expect(call.context).toMatchObject({
				chatId: session.id,
				workSessionId: "wses_1",
				workspaceId: "w1",
			});
		}
		// Kilo gives each call inside the script its own id.
		expect(new Set(calls.map((call) => call.context.callId)).size).toBe(2);
	});

	it("checks each call inside a script against the chat's rules for its desktop_<tool> name", async () => {
		const { client, session, calls } = await start(
			scriptTurn('return await tools.desktop.notes_echo({ text: "hi" })'),
			[{ action: "desktop_notes_echo", resource: "*", effect: "ask" }],
		);

		await client.session.prompt({ sessionID: session.id, text: "Echo hi" });

		await vi.waitFor(
			async () => expect(await client.permission.list({ sessionID: session.id })).toHaveLength(1),
			{ timeout: 20_000 },
		);
		const [request] = await client.permission.list({ sessionID: session.id });
		expect(request).toMatchObject({
			action: "desktop_notes_echo",
			metadata: { input: { text: "hi" } },
			source: { type: "tool", id: "call_execute" },
		});
		expect(calls).toHaveLength(0);
	});
});
