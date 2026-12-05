import {
	KernelService,
	KernelSystem,
	mainHost,
	type DomainObjectProvider,
	type PluginSdk,
} from "@kilo-desktop/kernel";
import { Chats, type ChatSummary } from "@kilo-desktop/plugin-core/contracts";

import {
	AutoArchive,
	AutoArchiveRule,
	DEFAULT_INACTIVE_DAYS,
	WorkSessions,
	type AutoArchiveState,
	type WorkSession,
} from "../../contracts/model";
import { decideAutoArchive, type AutoArchiveRuleEntry } from "./decide";

export interface AutoArchiveOptions {
	readonly now?: () => number;
	/** How often every work session is checked even when nothing changed (default: every minute). */
	readonly checkIntervalMs?: number;
}

interface PersistedAutoArchive extends Record<string, unknown>, AutoArchiveState {
	/** When the person last sent a message in each work session (ms). */
	lastUserMessageAt: Record<string, number>;
	/** Work sessions the person restored, left alone until their next turn starts. */
	restored: Record<string, true>;
}

const DAY_MS = 24 * 60 * 60 * 1000;

const isBusy = (chat: ChatSummary | undefined) =>
	chat !== undefined &&
	(chat.activity.status !== "idle" ||
		chat.activity.pendingPermissionIds.length > 0 ||
		chat.activity.pendingQuestionIds.length > 0);

/**
 * Automatic archiving: the `kilo.work-sessions/auto-archive` settings and the
 * `auto-archive` service that applies `auto-archive-rule` contributions.
 *
 * - Ownership: rules (this plugin's `inactive`, kilo.git's pull request
 *   rules) only answer per work session; this service alone archives, through
 *   `WorkSessions.setArchived`, so an automatic archive is local and undoable
 *   like the person's own (decision #40).
 * - Combining: a non-configurable rule always applies, a configurable one
 *   when the person (or its default) turned it on and its parent applies. Any
 *   `keep` beats every `archive`.
 * - Candidates: live, unpinned work sessions none of whose chats is working
 *   or waiting for the person, and that the person hasn't restored since
 *   their last turn started (a restore holds until the next turn).
 * - Rules get when the person last worked in the work session: the last
 *   message they sent in one of its root chats (`user-message`), else its
 *   creation. A work session seen for the first time without one takes its
 *   `updatedAt`, so outcomes from before this release don't archive it.
 * - Both are kept in kv (`auto-archive`) and dropped with their work session.
 * - Checks run serially and coalesce: at start, when settings, work sessions
 *   or rule contributions change, when a rule's `subscribe` fires, after the
 *   computer wakes, and every `checkIntervalMs`.
 */
export function activateAutoArchive(sdk: PluginSdk, options: AutoArchiveOptions = {}): void {
	const now = options.now ?? Date.now;
	const store = mainHost(sdk).storage.kv<PersistedAutoArchive>({
		namespace: "auto-archive",
		defaults: {
			rules: {},
			inactiveDays: DEFAULT_INACTIVE_DAYS,
			lastUserMessageAt: {},
			restored: {},
		},
	});
	const settings = (): AutoArchiveState => {
		const { rules, inactiveDays } = store.snapshot();
		return { rules, inactiveDays };
	};

	const provider: DomainObjectProvider<typeof AutoArchive> = sdk.domainObjects.provide(
		AutoArchive,
		() => ({
			initialState: settings(),
			methods: {
				update: ({ rules, inactiveDays }) => {
					const current = store.snapshot();
					store.set({
						rules: { ...current.rules, ...rules },
						inactiveDays: inactiveDays ?? current.inactiveDays,
					});
					provider.setState(settings());
					requestCheck();
					return provider.state;
				},
			},
		}),
	);

	sdk.extensions.implement(AutoArchiveRule, "inactive", {
		evaluate: ({ workSession, now: at }) =>
			at - workSession.updatedAt > provider.state.inactiveDays * DAY_MS
				? { verdict: "archive", reason: `inactive:${workSession.updatedAt}` }
				: null,
	});

	function rules(): AutoArchiveRuleEntry[] {
		return sdk.extensions.list(AutoArchiveRule).flatMap((contribution) =>
			contribution.implementation
				? [
						{
							key: contribution.key,
							metadata: contribution.metadata,
							implementation: contribution.implementation,
						},
					]
				: [],
		);
	}

	function candidates(): WorkSession[] {
		const chats = sdk.domainObjects.get(Chats)?.getState().chats ?? {};
		const { restored } = store.snapshot();
		return (sdk.domainObjects.get(WorkSessions)?.getState().workSessions ?? []).filter(
			(workSession) =>
				!workSession.archived &&
				!workSession.pinned &&
				!restored[workSession.id] &&
				!workSession.chatIds.some((chatId) => isBusy(chats[chatId])),
		);
	}

	/** The work session a root chat belongs to; subagents' messages come from the agent. */
	function rootChatWorkSession(chatId: string): string | null {
		const chat = sdk.domainObjects.get(Chats)?.getState().chats[chatId];
		return chat && chat.parentId === null ? chat.workSessionId : null;
	}

	function recordUserMessage(chatId: string): void {
		const id = rootChatWorkSession(chatId);
		if (!id) return;
		const { lastUserMessageAt } = store.snapshot();
		store.set({ lastUserMessageAt: { ...lastUserMessageAt, [id]: now() } });
	}

	function releaseRestored(chatId: string): void {
		const id = rootChatWorkSession(chatId);
		const { restored } = store.snapshot();
		if (!id || !restored[id]) return;
		const { [id]: _released, ...rest } = restored;
		store.set({ restored: rest });
		requestCheck();
	}

	function holdRestored({ before, after }: { before: WorkSession; after: WorkSession }): void {
		if (!before.archived || after.archived) return;
		const { restored } = store.snapshot();
		store.set({ restored: { ...restored, [after.id]: true } });
	}

	/** When the person last worked in each work session, first seen ones taking their `updatedAt`. */
	function userActivityAt(workSession: WorkSession): number {
		const { lastUserMessageAt } = store.snapshot();
		let recorded = lastUserMessageAt[workSession.id];
		if (recorded === undefined) {
			recorded = workSession.updatedAt;
			store.set({ lastUserMessageAt: { ...lastUserMessageAt, [workSession.id]: recorded } });
		}
		return Math.max(workSession.createdAt, recorded);
	}

	function prune(): void {
		const live = new Set(
			(sdk.domainObjects.get(WorkSessions)?.getState().workSessions ?? []).map(({ id }) => id),
		);
		const { lastUserMessageAt, restored } = store.snapshot();
		const keep = <T>(record: Record<string, T>) =>
			Object.fromEntries(Object.entries(record).filter(([id]) => live.has(id)));
		const nextTimes = keep(lastUserMessageAt);
		const nextRestored = keep(restored);
		if (
			Object.keys(nextTimes).length !== Object.keys(lastUserMessageAt).length ||
			Object.keys(nextRestored).length !== Object.keys(restored).length
		) {
			store.set({ lastUserMessageAt: nextTimes, restored: nextRestored });
		}
	}

	async function check(): Promise<void> {
		const workSessions = sdk.domainObjects.get(WorkSessions);
		if (!workSessions) return;
		const active = rules();
		if (active.length === 0) return;
		const state = provider.state;
		const at = now();
		for (const workSession of candidates()) {
			const reason = decideAutoArchive(
				active,
				state,
				{ workSession, now: at, userActivityAt: userActivityAt(workSession) },
				(key, error) => sdk.logger.warn(`Auto-archive rule ${key} failed`, error),
			);
			if (!reason) continue;
			try {
				// Archiving one at a time keeps each write and its `updated` event in order.
				// react-doctor-disable-next-line react-doctor/async-await-in-loop
				await workSessions.methods.setArchived({ id: workSession.id, archived: true });
				sdk.logger.info(`Archived work session ${workSession.id} automatically (${reason})`);
			} catch (error) {
				sdk.logger.warn(`Could not archive work session ${workSession.id} automatically`, error);
			}
		}
		prune();
	}

	let running = false;
	let requested = false;
	let started = false;
	function requestCheck(): void {
		if (!started) return;
		requested = true;
		if (running) return;
		running = true;
		void (async () => {
			while (requested) {
				requested = false;
				// react-doctor-disable-next-line react-doctor/async-await-in-loop
				await check().catch((error: unknown) =>
					sdk.logger.warn("Auto-archive check failed", error),
				);
			}
			running = false;
		})();
	}

	const stops: (() => void)[] = [];
	let ruleStops: (() => void)[] = [];
	let stopWorkSessions = () => {};
	let stopChats = () => {};
	let stopResume = () => {};
	function followRules(): void {
		for (const stop of ruleStops) stop();
		ruleStops = rules().flatMap((rule) => rule.implementation.subscribe?.(requestCheck) ?? []);
	}

	sdk.extensions.implement(KernelService, "auto-archive", {
		start: () => {
			started = true;
			followRules();
			stops.push(
				sdk.extensions.subscribe(AutoArchiveRule, () => {
					followRules();
					requestCheck();
				}),
				sdk.domainObjects.track(WorkSessions, {
					added: (handle) => {
						const stops = [handle.subscribe(requestCheck), handle.on("updated", holdRestored)];
						stopWorkSessions = () => {
							for (const stop of stops) stop();
						};
						requestCheck();
					},
					removed: () => stopWorkSessions(),
				}),
				sdk.domainObjects.track(Chats, {
					added: (handle) => {
						const stops = [
							handle.on("user-message", ({ chatId }) => recordUserMessage(chatId)),
							handle.on("turn-started", ({ chatId }) => releaseRestored(chatId)),
						];
						stopChats = () => {
							for (const stop of stops) stop();
						};
					},
					removed: () => stopChats(),
				}),
				sdk.domainObjects.track(KernelSystem, {
					added: (system) => {
						stopResume = system.on("resume", requestCheck);
					},
					removed: () => stopResume(),
				}),
			);
			const timer = setInterval(requestCheck, options.checkIntervalMs ?? 60 * 1000);
			timer.unref?.();
			stops.push(() => clearInterval(timer));
			requestCheck();
		},
		stop: () => {
			started = false;
			for (const stop of [
				...stops.splice(0),
				...ruleStops,
				stopWorkSessions,
				stopChats,
				stopResume,
			])
				stop();
			ruleStops = [];
		},
	});
}
