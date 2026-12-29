/**
 * One coordinator per main kernel, never per window. A grant arriving during
 * a check queues one fresh investigation. A run ID fences late progress from
 * cancelled checks; identity changes swap the whole local checkpoint.
 * Background checks are opt-in per account. Any check covers a slot that is already
 * due, while a future slot stays put, so checking again doesn't move the schedule.
 */
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, renameSync } from "node:fs";
import path from "node:path";
import {
	definePlugin,
	KernelError,
	KernelIdentity,
	KernelSystem,
	mainHost,
} from "@kilo-desktop/kernel";
import {
	Discovery,
	discoveryOwner,
	discoverySource,
	Models,
	type DiscoverySuggestion,
} from "@kilo-desktop/plugin-core/contracts";
import { Workspaces } from "@kilo-desktop/plugin-work-sessions/contracts";
import { Tasks, type ActivityState, type Run, type Source, type SourceState } from "../contracts";
import { reconcile } from "./cards";
import { CHECK_INTERVAL_MS, createScheduler, isDue } from "./scheduler";
import { instructions } from "./skills";

const disconnected = (source: Source): SourceState => ({
	source,
	status: "disconnected",
	scopes: [],
});
const empty = (): ActivityState => ({
	signedIn: false,
	sources: discoverySource.options.map(disconnected),
	cards: [],
	runs: [],
	background: { enabled: false },
});
const expired = (time: number) => Date.now() - time > 7 * 86400000;

export const activityMainEntry = definePlugin({
	register(sdk) {
		const storage = mainHost(sdk).storage;
		sdk.domainObjects.provide(Tasks, (ctx) => {
			const identity = ctx.domainObjects.get(KernelIdentity)!;
			const models = ctx.domainObjects.get(Models);
			const discovery = ctx.domainObjects.get(Discovery);
			const system = ctx.domainObjects.get(KernelSystem);
			const model = () => {
				const state = models?.getState();
				return (
					state?.preferences.preferred ??
					state?.configuredModel ??
					(state?.defaults.kilo
						? { aiProviderId: "kilo", modelId: state.defaults.kilo }
						: undefined)
				);
			};
			const workspaces = () =>
				(ctx.domainObjects.get(Workspaces)?.getState().workspaces ?? [])
					.slice(0, 100)
					.map(({ id, name, folders }) => ({
						id,
						name,
						folders: folders.map((folder) => path.basename(folder.path)),
					}));
			let owner = discoveryOwner(identity.getState().primary);
			function checkpoint() {
				if (!owner) return null;
				const namespace = `queue-${createHash("sha256").update(owner).digest("hex")}`;
				// Move this account's pre-rename checkpoint before the KV store writes defaults.
				const file = `${namespace}.json`;
				const previous = path.join(storage.dir, "..", "kilo.home", file);
				const current = path.join(storage.dir, file);
				if (!existsSync(current) && existsSync(previous)) {
					mkdirSync(storage.dir, { recursive: true });
					renameSync(previous, current);
				}
				return storage.kv({
					namespace,
					defaults: { agentId: randomUUID(), state: empty() },
				});
			}
			let store = checkpoint();
			let active: string | undefined;
			let queued = false;
			const scheduler = createScheduler({
				nextCheckAt() {
					const { background, sources } = ctx.state;
					const connected = store && sources.some((item) => item.accountId);
					return connected && background.enabled ? background.nextCheckAt : undefined;
				},
				ready() {
					const { online = true, suspended = false } = system?.getState() ?? {};
					// Before the models load, a check would run on the wrong one.
					return online && !suspended && (models?.getState().ready ?? true);
				},
				onDue() {
					if (!active) {
						void check();
						return;
					}
					save({ background: upcoming() });
					scheduler.update();
				},
			});
			/** Moves a slot that is missing or due to one interval from now. */
			function upcoming(): ActivityState["background"] {
				const { background } = ctx.state;
				const { enabled, nextCheckAt } = background;
				if (!enabled || (nextCheckAt !== undefined && !isDue(nextCheckAt))) return background;
				return { enabled, nextCheckAt: Date.now() + CHECK_INTERVAL_MS };
			}
			function restore(): ActivityState {
				const saved = Tasks.state.safeParse(store?.get("state"));
				const state = saved.success ? saved.data : empty();
				const restored: ActivityState = {
					...state,
					signedIn: !!owner,
					cards: state.cards.filter((card) => !expired(card.updatedAt)),
					// A queue saved before a source existed doesn't list it.
					sources: empty().sources.map((unknown) => {
						const item = state.sources.find(({ source }) => source === unknown.source) ?? unknown;
						if (item.status !== "checking" && item.status !== "authorizing") return item;
						return {
							...item,
							status: item.accountId ? "failed" : "reconnect",
							message: "Check interrupted. Try again.",
						};
					}),
					runs: state.runs
						.filter((run) => !expired(run.startedAt))
						.map((run) =>
							run.finishedAt
								? run
								: {
										...run,
										finishedAt: Date.now(),
										outcomes: run.sources.map((source) => ({ source, status: "failed" })),
									},
						),
				};
				if (state.runs.length || state.cards.length) store?.set({ state: restored });
				return restored;
			}
			function save(patch: Partial<ActivityState>) {
				const state = { ...ctx.state, ...patch };
				store?.set({ agentId: store.get("agentId"), state });
				ctx.setState(state);
			}
			function update(source: Source, change: Partial<SourceState>) {
				save({
					sources: ctx.state.sources.map((item) =>
						item.source === source ? { ...item, ...change } : item,
					),
				});
			}
			function finish(
				run: Run,
				outcomes: Run["outcomes"],
				{ proposals, unchecked }: { proposals: DiscoverySuggestion[]; unchecked: string[] },
				error?: string,
			) {
				const finishedAt = Date.now();
				const sources = ctx.state.sources.map((item): SourceState => {
					const result = outcomes.find((outcome) => outcome.source === item.source);
					if (!result)
						return item.status === "checking" && !queued
							? { ...item, status: "failed", message: error }
							: item;
					if (result.status === "reconnect")
						return {
							...disconnected(item.source),
							status: "reconnect",
							message: "Access expired. Reconnect to check again.",
						};
					if (result.status === "failed")
						return {
							...item,
							status: "failed",
							message: error ?? result.message ?? "Kilo could not finish this check. Try again.",
						};
					return {
						...item,
						status: "complete",
						lastSuccess: finishedAt,
						label: result.label ?? item.label,
						message: undefined,
					};
				});
				const retained = ctx.state.cards.filter(
					(card) =>
						!card.evidence.some((item) =>
							outcomes.some((o) => o.source === item.source && o.status === "reconnect"),
						),
				);
				const complete = outcomes.filter((o) => o.status === "complete").map((o) => o.source);
				save({
					cards: reconcile(retained, proposals, complete, unchecked),
					sources,
					runs: [{ ...run, finishedAt, outcomes }, ...ctx.state.runs.slice(1)],
				});
				active = undefined;
			}
			function failed(run: Run, message: string) {
				finish(
					run,
					run.sources.map((source) => ({ source, status: "failed" })),
					{ proposals: [], unchecked: [] },
					message,
				);
			}
			function cancel() {
				queued = false;
				if (!active) return;
				void discovery?.methods.cancel({ id: active }).catch(() => {});
				failed(ctx.state.runs[0]!, "Check cancelled. Try again.");
			}
			async function check() {
				if (active || !store) return;
				const sources = ctx.state.sources.flatMap(({ source, accountId, scopes }) =>
					accountId ? [{ source, accountId, scopes }] : [],
				);
				if (!sources.length) return;
				const run: Run = {
					id: randomUUID(),
					agentId: store.get("agentId"),
					sources: sources.map((item) => item.source),
					startedAt: Date.now(),
					outcomes: [],
				};
				active = run.id;
				save({
					cards: ctx.state.cards.filter((card) => !expired(card.updatedAt)),
					runs: [run, ...ctx.state.runs.filter((previous) => !expired(previous.startedAt))].slice(
						0,
						20,
					),
					sources: ctx.state.sources.map((item) =>
						item.accountId ? { ...item, status: "checking", message: undefined } : item,
					),
					background: upcoming(),
				});
				scheduler.update();
				try {
					if (!discovery) throw new KernelError("UNAVAILABLE", "Discovery unavailable.");
					const result = await discovery.methods.run({
						id: run.id,
						agentId: run.agentId,
						sources,
						instructions,
						prior: ctx.state.cards,
						workspaces: workspaces(),
						model: model(),
					});
					if (active !== run.id) return;
					finish(run, result.outcomes, result);
				} catch (error) {
					if (active !== run.id) return;
					failed(
						run,
						error instanceof KernelError && error.code === "BUSINESS"
							? error.message
							: "The Kilo agent could not complete the check. Saved results may be stale. Try again.",
					);
				}
				if (queued) {
					queued = false;
					await check();
				}
			}
			return {
				initialState: restore(),
				start() {
					identity.subscribe(({ primary }) => {
						const next = discoveryOwner(primary);
						if (next === owner) return;
						cancel();
						owner = next;
						store = checkpoint();
						ctx.setState(restore());
						scheduler.update();
					});
					system?.subscribe(scheduler.update);
					models?.subscribe(scheduler.update);
					discovery?.on("proposal", ({ id, proposal }) => {
						if (active === id) save({ cards: reconcile(ctx.state.cards, [proposal], []) });
					});
					discovery?.on("accessReduced", ({ id, source, scopes }) => {
						if (active !== id) return;
						save({
							sources: ctx.state.sources.map((item) =>
								item.source === source ? { ...item, scopes } : item,
							),
							cards: ctx.state.cards.filter(
								(card) => !card.evidence.some((item) => item.source === source),
							),
						});
					});
					scheduler.update();
					ctx.onDispose(() => {
						scheduler.stop();
						if (active) void discovery?.methods.cancel({ id: active }).catch(() => {});
						active = undefined;
						store = null;
					});
				},
				methods: {
					async connect({ source }) {
						if (!store || !discovery)
							throw new KernelError("UNAVAILABLE", "Sign in to Kilo to connect a source.");
						const before = ctx.state.sources.find((item) => item.source === source);
						if (before?.accountId || before?.status === "authorizing") return;
						const current = store;
						update(source, { status: "authorizing", message: undefined });
						try {
							const grant = await discovery.methods.connect({ source });
							if (
								store !== current ||
								!ctx.state.sources.some(
									(item) => item.source === source && item.status === "authorizing",
								)
							)
								return;
							update(source, { ...grant, status: "checking" });
						} catch (error) {
							if (
								store === current &&
								ctx.state.sources.some(
									(item) => item.source === source && item.status === "authorizing",
								)
							)
								update(source, {
									status: "reconnect",
									message:
										error instanceof KernelError ? error.message : "Could not connect. Try again.",
								});
							return;
						}
						if (active) queued = true;
						else await check();
					},
					async disconnect({ source }) {
						cancel();
						save({
							sources: ctx.state.sources.map((item) =>
								item.source === source ? disconnected(source) : item,
							),
							cards: ctx.state.cards.filter(
								(card) => !card.evidence.some((item) => item.source === source),
							),
						});
						await discovery?.methods.disconnect({ source });
					},
					refresh: check,
					cancel,
					setBackgroundChecks({ enabled }) {
						if (!store)
							throw new KernelError("UNAVAILABLE", "Sign in to Kilo to turn on background checks.");
						const last = ctx.state.runs[0]?.startedAt ?? 0;
						const nextCheckAt = Math.max(Date.now(), last + CHECK_INTERVAL_MS);
						save({ background: enabled ? { enabled, nextCheckAt } : { enabled } });
						scheduler.update();
					},
					setWorkspace({ id, workspaceId }) {
						save({
							cards: ctx.state.cards.map((card) =>
								card.id === id ? { ...card, workspaceId, workspaceChosen: true } : card,
							),
						});
					},
					clear() {
						cancel();
						save({ cards: [], runs: [] });
					},
				},
			};
		});
	},
});
