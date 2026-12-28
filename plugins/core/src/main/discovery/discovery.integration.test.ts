import { randomUUID } from "node:crypto";
import { definePlugin, KernelIdentityProvider } from "@kilo-desktop/kernel";
import { createMainKernel } from "@kilo-desktop/kernel/main";
import { createMemoryStorage, createTestHost, testPlugin } from "@kilo-desktop/kernel/testing";
import { expect, it, onTestFinished, vi } from "vitest";
import manifest from "../../../plugin.json";
import {
	CORE_DEFINITIONS,
	Discovery,
	type DiscoveryRequest,
	type DiscoverySource,
} from "../../contracts";
import { GithubCliError, type GithubQuery } from "./github-cli";
import { provideDiscovery } from "./index";
import type { DiscoveryRunner } from "./runner";

async function boot(run: DiscoveryRunner, github?: GithubQuery) {
	const storage = createMemoryStorage("/profile/core");
	const net = vi.fn<typeof fetch>();
	const main = createMainKernel({
		host: createTestHost(),
		hostServices: () => ({ storage, net: { fetch: net } }),
		registrations: [
			{
				manifest,
				definitions: CORE_DEFINITIONS,
				entry: definePlugin({
					register(sdk) {
						sdk.extensions.implement(KernelIdentityProvider, "kilo-account", {
							current: () => ({ id: "person" }),
							subscribe: () => () => {},
						});
						provideDiscovery(sdk, run, github);
					},
				}),
			},
			...["kilo.activity", "test.other"].map((id) =>
				testPlugin(id, { manifest: { requires: { [Discovery.id]: "optional" } } }),
			),
		],
	});
	await main.start();
	onTestFinished(() => main.stop());
	const agentId = randomUUID();
	const input = (source: DiscoverySource, accountId = "test"): DiscoveryRequest => ({
		id: randomUUID(),
		agentId,
		instructions: "Check",
		sources: [{ source, accountId, scopes: [] }],
		prior: [],
		workspaces: [],
	});
	const methodsFor = (id: string) => main.sdkFor(id).domainObjects.get(Discovery)!.methods;
	return { input, methods: methodsFor("kilo.activity"), other: methodsFor("test.other"), net };
}

it("only accepts Activity in main and stops failed agent retries at the daily account budget", async () => {
	const run = vi.fn(async () => {
		throw new Error("offline");
	});
	const { input, methods, other, net } = await boot(run);
	await expect(other.run(input("jira"))).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
	for (let i = 0; i < 20; i++) await expect(methods.run(input("jira"))).rejects.toThrow();
	await expect(methods.run(input("jira"))).rejects.toThrow(/daily discovery limit/i);
	expect(run).toHaveBeenCalledTimes(20);
	expect(net).not.toHaveBeenCalled();
});

it("reads GitHub only while the CLI uses the account the person approved", async () => {
	let account = 7;
	const github = vi.fn<GithubQuery>(async (query) => ({
		data: query.includes("viewer { databaseId")
			? { viewer: { databaseId: account, login: "ada" } }
			: { results: { issueCount: 0, pageInfo: { hasNextPage: false }, nodes: [] } },
		errors: [],
	}));
	const outcomes = [{ source: "github", status: "complete" }];
	const { input, methods } = await boot(async ({ loadTools }) => {
		const tools = await loadTools();
		await tools.find(({ name }) => name === "github_search")!.execute({ search: "is:open" });
		return { proposals: [], outcomes };
	}, github);
	const reconnect = { outcomes: [{ source: "github", status: "reconnect" }] };

	await expect(methods.run(input("github", "7"))).resolves.toMatchObject(reconnect);
	expect(github).not.toHaveBeenCalled();

	await expect(methods.connect({ source: "github" })).resolves.toEqual({
		accountId: "7",
		label: "ada",
		scopes: [],
	});
	await expect(methods.run(input("github", "7"))).resolves.toMatchObject({ outcomes });

	account = 8;
	await expect(methods.run(input("github", "7"))).resolves.toMatchObject(reconnect);
	account = 7;
	await expect(methods.run(input("github", "7"))).resolves.toMatchObject(reconnect);

	await methods.connect({ source: "github" });
	await methods.disconnect({ source: "github" });
	await expect(methods.run(input("github", "7"))).resolves.toMatchObject(reconnect);
});

it.each([
	["missing", /Install the GitHub CLI/],
	["signed-out", /gh auth login/],
	["failed", /Could not reach GitHub/],
] as const)("explains how to connect when the CLI is %s", async (reason, message) => {
	const { methods } = await boot(vi.fn(), async () => {
		throw new GithubCliError(reason);
	});
	await expect(methods.connect({ source: "github" })).rejects.toThrow(message);
});
