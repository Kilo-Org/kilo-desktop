/**
 * One coordinator per main kernel, never per window. A grant arriving during
 * a check queues one fresh investigation. A run ID fences late progress from
 * cancelled checks; identity changes swap the whole local checkpoint.
 * Background checks are opt-in per account. Any check covers a slot that is already
 * due, while a future slot stays put, so checking again doesn't move the schedule.
 *
 * A task is open, or held once the person added, started, snoozed, archived or reopened it.
 * Checks only touch open tasks: they archive the ones they find finished, and one the
 * person then reopens is held, so the next check doesn't archive it again. Where a task
 * stands is derived, never stored: a work session owns its own archived state, so a
 * started task follows it, and one whose work session is deleted is open again. Without
 * an account, tasks go to a local checkpoint, which the next account to sign in takes over.
 */
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, renameSync } from "node:fs";
import path from "node:path";
import {
	definePlugin,
	KernelError,
	KernelIdentity,
	KernelOs,
	KernelSystem,
	mainHost,
} from "@kilo-desktop/kernel";
import {
	Discovery,
	discoveryOwner,
	discoverySource,
	Models,
	type DiscoveryFinished,
	type DiscoverySuggestion,
} from "@kilo-desktop/plugin-core/contracts";
import { Workspaces, WorkSessions } from "@kilo-desktop/plugin-work-sessions/contracts";
import {
	Tasks,
	type ActivityState,
	type Card,
	type Run,
	type Source,
	type SourceState,
} from "../contracts";
import { createAlarm } from "./alarm";
import { createAttachments } from "./attachments";
import { type Checkpoint, readCheckpoint, writeCheckpoint } from "./checkpoint";
import {
	handledLinks,
	heldCards,
	MAX_CARDS,
	openCards,
	reconcile,
	tombstone,
	withdraw,
} from "./cards";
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
	snoozed: {},
});
const expired = (time: number) => Date.now() - time > 7 * 86400000;
const SIGNED_OUT = "queue-signed-out";
/** Enough to keep checks from suggesting recent work again. */
const MAX_ARCHIVED_SUGGESTIONS = 100;

function withoutExpired(state: ActivityState): Card[] {
	const held = new Set(heldCards(state));
	return state.cards.filter((card) => held.has(card) || card.kept || !expired(card.updatedAt));
}

export const activityMainEntry = definePlugin({
	register(sdk) {
		const storage = mainHost(sdk).storage;
		sdk.domainObjects.provide(Tasks, (ctx) => {
			const identity = ctx.domainObjects.get(KernelIdentity)!;
			const models = ctx.domainObjects.get(Models);
			const discovery = ctx.domainObjects.get(Discovery);
			const system = ctx.domainObjects.get(KernelSystem);
			const workSessions = ctx.domainObjects.get(WorkSessions);
			const attachments = createAttachments(storage.dir);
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
			const openStore = (namespace: string) =>
				storage.kv<Checkpoint>({
					namespace,
					defaults: {
						agentId: randomUUID(),
						state: empty(),
						held: { cards: [], snoozed: {} },
					},
				});
			function checkpoint() {
				if (!owner) return openStore(SIGNED_OUT);
				const namespace = `queue-${createHash("sha256").update(owner).digest("hex")}`;
				// Move this account's pre-rename checkpoint before the KV store writes defaults.
				const file = `${namespace}.json`;
				const previous = path.join(storage.dir, "..", "kilo.home", file);
				const current = path.join(storage.dir, file);
				if (!existsSync(current) && existsSync(previous)) {
					mkdirSync(storage.dir, { recursive: true });
					renameSync(previous, current);
				}
				return openStore(namespace);
			}
			let store: ReturnType<typeof checkpoint> | null = checkpoint();
			let active: string | undefined;
			let queued = false;
			const scheduler = createScheduler({
				nextCheckAt() {
					const { background, sources } = ctx.state;
					const connected = owner && sources.some((item) => item.accountId);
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
			const alarm = createAlarm({
				nextAt() {
					const times = Object.values(ctx.state.snoozed).flatMap(({ until }) => until ?? []);
					return times.length ? Math.min(...times) : undefined;
				},
				onDue() {
					const due = Object.entries(ctx.state.snoozed).filter(
						([, { until }]) => until !== null && until <= Date.now(),
					);
					wake(due.map(([id]) => id));
				},
			});
			/** Moves a slot that is missing or due to one interval from now. */
			function upcoming(): ActivityState["background"] {
				const { background } = ctx.state;
				const { enabled, nextCheckAt } = background;
				if (!enabled || (nextCheckAt !== undefined && !isDue(nextCheckAt))) return background;
				return { enabled, nextCheckAt: Date.now() + CHECK_INTERVAL_MS };
			}
			/** Moves what was added while signed out to the account that signed in. */
			function adoptSignedOut(state: ActivityState): ActivityState {
				if (!owner) return state;
				const local = openStore(SIGNED_OUT);
				const { cards, snoozed } = readCheckpoint(local, empty());
				if (!cards.length && !Object.keys(snoozed).length) return state;
				const adopted = {
					...state,
					cards: [...cards, ...state.cards],
					snoozed: { ...state.snoozed, ...snoozed },
				};
				if (store) writeCheckpoint(store, adopted);
				local.clear();
				return adopted;
			}
			function restore(): ActivityState {
				const state = adoptSignedOut(store ? readCheckpoint(store, empty()) : empty());
				const known = workSessions?.getState().workSessions.map(({ id }) => id);
				const deleted = (card: Card) =>
					card.workSessionId && known && !known.includes(card.workSessionId);
				const restored: ActivityState = {
					...state,
					signedIn: !!owner,
					cards: withoutExpired(state).map((card) =>
						deleted(card) ? { ...card, workSessionId: undefined, kept: true } : card,
					),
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
				if (store && (state.runs.length || state.cards.length || Object.keys(state.snoozed).length))
					writeCheckpoint(store, restored);
				return restored;
			}
			function save(patch: Partial<ActivityState>) {
				const state = { ...ctx.state, ...patch };
				if (store) writeCheckpoint(store, state);
				ctx.setState(state);
			}
			/** Tasks being deleted together with their work session. */
			const removing = new Set<string>();
			function changeCard(id: string, change: Partial<Card>) {
				save({
					cards: ctx.state.cards.map((item) => (item.id === id ? { ...item, ...change } : item)),
				});
			}
			function removeCards(gone: (card: Card) => boolean) {
				const removed = ctx.state.cards.filter(gone);
				const ids = new Set(removed.map(({ id }) => id));
				save({
					cards: ctx.state.cards.filter(({ id }) => !ids.has(id)),
					snoozed: withoutSnooze(ids),
				});
				alarm.update();
				return Promise.all(removed.map((card) => attachments.remove(card.attachments)));
			}
			function withoutSnooze(ids: ReadonlySet<string>) {
				return Object.fromEntries(Object.entries(ctx.state.snoozed).filter(([id]) => !ids.has(id)));
			}
			/** Ends snoozes, so each item is back where it was. */
			function wake(ids: readonly string[]) {
				const ended = new Set(ids.filter((id) => ctx.state.snoozed[id]));
				if (!ended.size) return;
				save({
					cards: ctx.state.cards.map((card) =>
						ended.has(card.id) && !card.manual ? { ...card, kept: true } : card,
					),
					snoozed: withoutSnooze(ended),
				});
			}
			/** The task and work session an id stands for. */
			function find(id: string) {
				const card = ctx.state.cards.find((item) => item.id === id && !item.deleted);
				const sessionId = card ? card.workSessionId : id;
				const session = workSessions
					?.getState()
					.workSessions.find((workSession) => workSession.id === sessionId);
				if (!card && !session) throw new KernelError("NOT_FOUND", "This item no longer exists.");
				return { card, session };
			}
			function findAttachment(id: string, attachmentId: string) {
				const found = find(id).card?.attachments?.find((item) => item.id === attachmentId);
				if (!found) throw new KernelError("NOT_FOUND", "This attachment no longer exists.");
				return found;
			}
			const itemOf = (workSessionId: string) =>
				ctx.state.cards.find((card) => card.workSessionId === workSessionId)?.id ?? workSessionId;
			function withoutOldArchives(cards: Card[]) {
				const old = new Set(
					cards
						.filter((card) => card.archivedAt !== undefined && !card.manual)
						.toSorted((a, b) => b.archivedAt! - a.archivedAt!)
						.slice(MAX_ARCHIVED_SUGGESTIONS),
				);
				return cards.filter((card) => !old.has(card));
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
				{
					proposals,
					unchecked,
					finished,
				}: {
					proposals: DiscoverySuggestion[];
					unchecked: string[];
					finished: DiscoveryFinished[];
				},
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
				const retained = withdraw(ctx.state, (source) =>
					outcomes.some((o) => o.source === source && o.status === "reconnect"),
				);
				const complete = outcomes.filter((o) => o.status === "complete").map((o) => o.source);
				save({
					cards: withoutOldArchives(
						reconcile(
							{ cards: retained, snoozed: ctx.state.snoozed },
							proposals,
							complete,
							unchecked,
							finished,
						),
					),
					sources,
					runs: [{ ...run, finishedAt, outcomes }, ...ctx.state.runs.slice(1)],
				});
				active = undefined;
			}
			function failed(run: Run, message: string) {
				finish(
					run,
					run.sources.map((source) => ({ source, status: "failed" })),
					{ proposals: [], unchecked: [], finished: [] },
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
				if (active || !owner || !store) return;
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
					cards: withoutExpired(ctx.state),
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
				const held = heldCards(ctx.state);
				const open = openCards(ctx.state);
				const prior = [
					...open.filter(({ kept }) => !kept),
					...open.filter(({ kept }) => kept),
				].slice(0, MAX_CARDS);
				try {
					if (!discovery) throw new KernelError("UNAVAILABLE", "Discovery unavailable.");
					const result = await discovery.methods.run({
						id: run.id,
						agentId: run.agentId,
						sources,
						instructions,
						prior,
						handled: handledLinks(held).slice(0, 200),
						workspaces: workspaces(),
						model: model(),
					});
					if (active !== run.id) return;
					// The check says nothing about tasks it was not given, such as one whose snooze just ended.
					const given = new Set(prior.map(({ id }) => id));
					const missed = ctx.state.cards.filter(({ id, kept }) => kept && !given.has(id));
					finish(run, result.outcomes, {
						proposals: result.proposals,
						finished: result.finished,
						unchecked: [
							...result.unchecked,
							...missed.flatMap(({ evidence }) => evidence.map(({ url }) => url)),
						],
					});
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
						alarm.update();
					});
					system?.subscribe(() => {
						scheduler.update();
						alarm.update();
					});
					workSessions?.on("updated", ({ before, after }) => {
						if (after.archived && !before.archived) wake([itemOf(after.id)]);
					});
					workSessions?.on("deleted", ({ workSession: { id, archived } }) => {
						const card = ctx.state.cards.find((item) => item.workSessionId === id);
						if (!card) return wake([id]);
						if (removing.has(card.id)) return;
						changeCard(card.id, {
							workSessionId: undefined,
							...(archived ? { archivedAt: Date.now() } : { kept: true }),
						});
					});
					models?.subscribe(scheduler.update);
					discovery?.on("proposal", ({ id, proposal }) => {
						if (active === id) save({ cards: reconcile(ctx.state, [proposal], []) });
					});
					discovery?.on("accessReduced", ({ id, source, scopes }) => {
						if (active !== id) return;
						save({
							sources: ctx.state.sources.map((item) =>
								item.source === source ? { ...item, scopes } : item,
							),
							cards: withdraw(ctx.state, (item) => item === source),
						});
					});
					scheduler.update();
					alarm.update();
					ctx.onDispose(() => {
						scheduler.stop();
						alarm.stop();
						if (active) void discovery?.methods.cancel({ id: active }).catch(() => {});
						active = undefined;
						store = null;
					});
				},
				methods: {
					async connect({ source }) {
						if (!owner || !discovery)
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
						});
						await removeCards((card) => card.evidence.some((item) => item.source === source));
						await discovery?.methods.disconnect({ source });
					},
					refresh: check,
					cancel,
					setBackgroundChecks({ enabled }) {
						if (!owner)
							throw new KernelError("UNAVAILABLE", "Sign in to Kilo to turn on background checks.");
						const last = ctx.state.runs[0]?.startedAt ?? 0;
						const nextCheckAt = Math.max(Date.now(), last + CHECK_INTERVAL_MS);
						save({ background: enabled ? { enabled, nextCheckAt } : { enabled } });
						scheduler.update();
					},
					setWorkspace({ id, workspaceId }) {
						changeCard(id, { workspaceId, workspaceChosen: true });
					},
					async addTask({ title, note, workspaceId, attachments: files }) {
						const saved = await attachments.save(files);
						const id = randomUUID();
						const card: Card = {
							id,
							title,
							why: "",
							action: "Start session",
							workspaceId,
							score: 100,
							evidence: [],
							updatedAt: Date.now(),
							manual: true,
							...(note && { note }),
							...(saved.length > 0 && { attachments: saved }),
						};
						save({ cards: [card, ...ctx.state.cards] });
						return { id };
					},
					async remove({ id, worktree }) {
						const { card, session } = find(id);
						let worktreeError: string | undefined;
						if (session && workSessions) {
							// Its task goes too, so it must not return to To-do in between.
							removing.add(id);
							try {
								const result = await workSessions.methods.remove({
									id: session.id,
									...(worktree === "delete" && { removeCopy: true }),
									...(worktree === "keep" && { keepCopy: true }),
								});
								if (!result.deleted)
									throw new KernelError("UNAVAILABLE", "The session was not deleted.");
								worktreeError = result.copyError;
							} finally {
								removing.delete(id);
							}
						}
						if (card && !card.manual) {
							const cards = ctx.state.cards.map((item) =>
								item.id === id ? tombstone(item) : item,
							);
							save({ cards: withoutOldArchives(cards), snoozed: withoutSnooze(new Set([id])) });
							alarm.update();
						} else await removeCards((item) => item.id === id);
						return worktreeError === undefined ? {} : { worktreeError };
					},
					readAttachment: ({ id, attachmentId }) =>
						attachments.read(findAttachment(id, attachmentId)),
					async revealAttachment({ id, attachmentId }) {
						const path = attachments.locate(findAttachment(id, attachmentId));
						await ctx.domainObjects.get(KernelOs)?.methods.showItemInFolder({ path });
					},
					markRead({ id }) {
						if (find(id).card?.unread) changeCard(id, { unread: undefined });
					},
					startTask({ id, workSessionId }) {
						find(id);
						wake([id]);
						changeCard(id, {
							workSessionId,
							archivedAt: undefined,
							finished: undefined,
							unread: undefined,
						});
					},
					snooze({ id, until }) {
						const { card, session } = find(id);
						if (session ? session.archived : card?.archivedAt !== undefined)
							throw new KernelError("VALIDATION", "Restore this item before you snooze it.");
						if (until !== null && until <= Date.now())
							throw new KernelError("VALIDATION", "Choose a time in the future.");
						changeCard(id, { unread: undefined });
						save({ snoozed: { ...ctx.state.snoozed, [id]: { until } } });
						alarm.update();
					},
					unsnooze({ id }) {
						wake([id]);
						alarm.update();
					},
					async setArchived({ id, archived }) {
						const { card, session } = find(id);
						if (session) await workSessions?.methods.setArchived({ id: session.id, archived });
						wake([id]);
						if (card && !session)
							changeCard(
								id,
								archived
									? { archivedAt: Date.now(), unread: undefined }
									: {
											unread: undefined,
											archivedAt: undefined,
											finished: undefined,
											kept: true,
											...(card.finished !== undefined && { reopened: true }),
										},
							);
						save({ cards: withoutOldArchives(ctx.state.cards) });
						alarm.update();
					},
					async clear() {
						cancel();
						save({ runs: [] });
						await removeCards((card) => !card.manual);
					},
				},
			};
		});
	},
});
