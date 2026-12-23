import { mkdtemp, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
	createKiloSmallContextPluginSource,
	KILO_SMALL_CONTEXT_PLUGIN_FILENAME,
	reconcileKiloSmallContextPlugin,
} from "./kilo-small-context-plugin.js";

interface UserMessage {
	role: string;
	model?: { providerID: string; modelID: string };
	tools?: Record<string, boolean>;
}

interface Hooks {
	config(config: unknown): Promise<void>;
	"chat.message"(input: object, output: { message: UserMessage }): Promise<void>;
	"experimental.chat.messages.transform"(
		input: object,
		output: { messages: { info: UserMessage }[] },
	): Promise<void>;
}

const EXTRAS_OFF = {
	cron_create: false,
	cron_list: false,
	cron_delete: false,
	schedule_wakeup: false,
	cancel_wakeup: false,
	board_post: false,
	board_read: false,
	kilo_local_recall: false,
};

const withContext = (context?: number) => ({
	provider: {
		local: { models: { "org/qwen": context === undefined ? {} : { limit: { context } } } },
	},
});

const from = (modelID: string, providerID = "local"): UserMessage => ({
	role: "user",
	model: { providerID, modelID },
});

async function hooksFor(config: unknown): Promise<Hooks> {
	const source = createKiloSmallContextPluginSource();
	const url = `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`;
	const { default: plugin } = (await import(url)) as { default: { server(): Promise<Hooks> } };
	const hooks = await plugin.server();
	await hooks.config(config);
	return hooks;
}

async function toolsOf(config: unknown, message: UserMessage) {
	const hooks = await hooksFor(config);
	await hooks["chat.message"]({}, { message });
	return message.tools;
}

describe("Kilo small-context plugin", () => {
	it.each([32_768, 65_536])("turns the extras off for a model with %i tokens", async (context) => {
		expect(await toolsOf(withContext(context), from("org/qwen"))).toEqual(EXTRAS_OFF);
	});

	it.each([
		["a larger context", withContext(65_537), from("org/qwen")],
		["an unknown context", withContext(0), from("org/qwen")],
		["no limit", withContext(), from("org/qwen")],
		["a model that isn't in the config", withContext(32_768), from("claude", "kilo")],
		["no providers", {}, from("org/qwen")],
		["no recorded model", withContext(32_768), { role: "user" }],
	])("leaves every tool on with %s", async (_label, config, message) => {
		expect(await toolsOf(config, message)).toBeUndefined();
	});

	it("keeps what the message already set", async () => {
		const message = { ...from("org/qwen"), tools: { bash: false } };

		expect(await toolsOf(withContext(65_536), message)).toEqual({ ...EXTRAS_OFF, bash: false });
	});

	it("covers the messages Kilo writes itself, such as after compacting", async () => {
		const hooks = await hooksFor(withContext(65_536));
		const messages = [
			{ info: from("org/qwen") },
			{ info: { role: "assistant" } },
			{ info: from("claude", "kilo") },
		];

		await hooks["experimental.chat.messages.transform"]({}, { messages });

		expect(messages.map(({ info }) => (info as UserMessage).tools)).toEqual([
			EXTRAS_OFF,
			undefined,
			undefined,
		]);
	});

	it("writes the plugin into Desktop's managed plugin directory", async () => {
		const directory = path.join(
			await mkdtemp(path.join(os.tmpdir(), "kilo-small-context-")),
			"kilo-plugins",
		);

		await reconcileKiloSmallContextPlugin(directory);

		await expect(
			readFile(path.join(directory, KILO_SMALL_CONTEXT_PLUGIN_FILENAME), "utf8"),
		).resolves.toBe(createKiloSmallContextPluginSource());
	});
});
