import { randomUUID } from "node:crypto";
import { definePlugin, KernelIdentityProvider } from "@kilo-desktop/kernel";
import { createMainKernel } from "@kilo-desktop/kernel/main";
import { createMemoryStorage, createTestHost, testPlugin } from "@kilo-desktop/kernel/testing";
import { expect, it, onTestFinished, vi } from "vitest";
import manifest from "../../../plugin.json";
import { CORE_DEFINITIONS, Discovery, type DiscoveryRequest } from "../../contracts";
import { provideDiscovery } from "./index";

it("only accepts Activity in main and stops failed agent retries at the daily account budget", async () => {
	const storage = createMemoryStorage("/profile/core");
	const net = vi.fn<typeof fetch>();
	const run = vi.fn(async () => {
		throw new Error("offline");
	});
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
						provideDiscovery(sdk, run);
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
	const input = (): DiscoveryRequest => ({
		id: randomUUID(),
		agentId,
		instructions: "Check",
		sources: [{ source: "jira", accountId: "test", scopes: [] }],
		prior: [],
		workspaces: [],
	});
	const methods = main.sdkFor("kilo.activity").domainObjects.get(Discovery)!.methods;
	await expect(
		main.sdkFor("test.other").domainObjects.get(Discovery)!.methods.run(input()),
	).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
	for (let i = 0; i < 20; i++) await expect(methods.run(input())).rejects.toThrow();
	await expect(methods.run(input())).rejects.toThrow(/daily discovery limit/i);
	expect(run).toHaveBeenCalledTimes(20);
	expect(net).not.toHaveBeenCalled();
});
