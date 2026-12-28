/**
 * OAuth, the GitHub CLI and tool capabilities stay in main. Only the Activity coordinator may
 * request a run; changing accounts invalidates both outstanding consent and
 * active investigations. Run budgets are independent of editable history.
 */
import { createHash } from "node:crypto";
import {
	environmentReady,
	KernelError,
	KernelIdentity,
	mainHost,
	type PluginSdk,
} from "@kilo-desktop/kernel";
import { Discovery, discoveryOwner, type DiscoverySource } from "../../contracts";
import { onlyCallers } from "../agent/callers";
import { createAuthorization } from "./authorization";
import { openGateway } from "./gateway";
import { createGithubAccess } from "./github-access";
import { createGithubQuery } from "./github-cli";
import { openGithubGateway } from "./github-gateway";
import { investigate } from "./investigate";
import type { DiscoveryRunner } from "./runner";

const guard = onlyCallers(["kilo.activity"], "Only Activity can request discovery.");

export function provideDiscovery(
	sdk: PluginSdk,
	run: DiscoveryRunner,
	github = createGithubQuery(() => environmentReady(sdk)),
) {
	sdk.domainObjects.provide(Discovery, (ctx) => {
		const identity = ctx.domainObjects.get(KernelIdentity)!;
		let owner = discoveryOwner(identity.getState().primary);
		const pending = new Map<string, AbortController>();
		const auth = createAuthorization(sdk);
		const githubAccess = createGithubAccess(sdk, github);
		const disconnect = async (key: string, source: DiscoverySource) =>
			source === "github" ? githubAccess.disconnect(key) : auth.disconnect(key, source);
		function stop() {
			for (const controller of pending.values()) controller.abort();
			pending.clear();
		}
		function account() {
			if (!owner) throw new KernelError("PERMISSION_DENIED", "Sign in to Kilo first.");
			return owner;
		}
		async function bounded<T>(
			id: string,
			work: (owner: string, signal: AbortSignal) => Promise<T>,
		) {
			const controller = new AbortController();
			const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(300_000)]);
			pending.get(id)?.abort();
			pending.set(id, controller);
			try {
				const result = await work(account(), signal);
				signal.throwIfAborted();
				return result;
			} finally {
				controller.abort();
				if (pending.get(id) === controller) pending.delete(id);
			}
		}
		return {
			initialState: {},
			start() {
				ctx.onDispose(stop);
				identity.subscribe(({ primary }) => {
					const next = discoveryOwner(primary);
					if (owner !== next) {
						stop();
						owner = next;
					}
				});
			},
			methods: {
				connect({ source }, caller) {
					guard(caller);
					return bounded(source, async (key, signal) => {
						const { accountId, label, scopes } =
							source === "github"
								? await githubAccess.connect(key, signal)
								: await auth.connect(key, source, signal);
						return { accountId, label, scopes };
					});
				},
				disconnect({ source }, caller) {
					guard(caller);
					pending.get(source)?.abort();
					return disconnect(account(), source);
				},
				cancel({ id }, caller) {
					guard(caller);
					pending.get(id)?.abort();
				},
				run(input, caller) {
					guard(caller);
					return bounded(input.id, async (key, signal) => {
						const namespace = `discovery-budget-${createHash("sha256").update(key).digest("hex")}`;
						const usage = mainHost(sdk).storage.kv({ namespace, defaults: { day: "", count: 0 } });
						const day = new Date().toISOString().slice(0, 10);
						const count = usage.get("day") === day ? usage.get("count") : 0;
						if (count >= 20)
							throw new KernelError(
								"BUSINESS",
								"Daily discovery limit reached. Try again tomorrow.",
							);
						usage.set({ day, count: count + 1 });
						const result = await investigate(input, {
							run,
							signal,
							open: (source, grant, abort) =>
								source === "github"
									? openGithubGateway(grant, abort, github)
									: openGateway(
											source,
											grant,
											abort,
											(url, init) => mainHost(sdk).net.fetch(url, init),
											(shapes) =>
												ctx.logger.warn("Slack message not quoted", { runId: input.id, shapes }),
										),
							grant: async (source) =>
								source === "github" ? githubAccess.get(key) : auth.get(key, source, signal),
							trace: (name, failure) =>
								failure
									? ctx.logger.warn("Discovery operation failed", {
											runId: input.id,
											name,
											failure,
										})
									: ctx.logger.debug("Discovery operation", { runId: input.id, name }),
							reject: (rejection) =>
								ctx.logger.warn("Rejected discovery suggestion", { runId: input.id, ...rejection }),
							publish: (proposal) => ctx.emit("proposal", { id: input.id, proposal }),
							refresh: (source, scopes) =>
								ctx.emit("accessReduced", { id: input.id, source, scopes }),
						});
						signal.throwIfAborted();
						await Promise.all(
							result.outcomes
								.filter((item) => item.status === "reconnect")
								.map(({ source }) => disconnect(key, source)),
						);
						return result;
					});
				},
			},
		};
	});
}
