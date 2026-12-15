import {
	KernelError,
	mainHost,
	type DomainObjectHandle,
	type PluginSdk,
} from "@kilo-desktop/kernel";
import { Chats } from "@kilo-desktop/plugin-core/contracts";

import { CHAT_PLUGIN_ID, KeepAwake, PromptQueues } from "../contracts";

const WAKEUP_HANDOFF_MS = 5_000;
const WAKEUP_EXPIRY_MS = 60_000;
const FIRST_RETRY_MS = 1_000;
const MAX_RETRY_MS = 15_000;

/**
 * One app-wide lease, owned by main rather than a window. Chat and queue
 * projections are authoritative; the only work retained locally is the short
 * handoff from the last wakeup event to the resumed turn. Replacing the chat
 * stream or disabling Keep Awake fences outstanding snapshot retries.
 */
export function activateKeepAwake(sdk: PluginSdk): void {
	const { sleepInhibitor, storage } = mainHost(sdk);
	const store = sleepInhibitor
		? storage.kv({ namespace: "keep-awake", defaults: { confirmed: false } })
		: undefined;
	sdk.domainObjects.provide(KeepAwake, (ctx) => {
		let chats: DomainObjectHandle<typeof Chats> | null = null;
		let queues: DomainObjectHandle<typeof PromptQueues> | null = null;
		let release: (() => void) | undefined;
		let nativeError: string | undefined;
		let wakeupError: string | undefined;
		let previousWakeups = new Set<string>();
		const handoffs = new Map<string, ReturnType<typeof setTimeout>>();
		let coverage:
			| {
					directories: Set<string>;
					pending: boolean;
					dirty: boolean;
					retry: ReturnType<typeof setTimeout> | undefined;
					expiry: ReturnType<typeof setTimeout> | undefined;
					backoff: number;
			  }
			| undefined;

		function cancelHandoff(id: string) {
			clearTimeout(handoffs.get(id));
			handoffs.delete(id);
		}

		function releaseLease() {
			const stop = release;
			release = undefined;
			try {
				stop?.();
			} catch (error) {
				ctx.logger.warn("Could not release Keep Awake", error);
			}
		}

		function setLease(wanted: boolean) {
			if (!wanted) {
				releaseLease();
			} else if (!release && !nativeError && sleepInhibitor) {
				try {
					release = sleepInhibitor.acquire();
				} catch (error) {
					ctx.logger.warn("Could not acquire Keep Awake", error);
					nativeError = "Could not prevent idle sleep. Turn Keep Awake off and on to retry.";
				}
			}
			const active = release !== undefined;
			const error = nativeError ?? wakeupError;
			if (ctx.state.active !== active || ctx.state.error !== error) {
				ctx.update((state) => ({ ...state, active, error }));
			}
		}

		function stopFollowing() {
			clearTimeout(coverage?.retry);
			clearTimeout(coverage?.expiry);
			coverage = undefined;
			previousWakeups.clear();
			for (const id of handoffs.keys()) cancelHandoff(id);
		}

		async function refresh(
			current: NonNullable<typeof coverage>,
			handle: DomainObjectHandle<typeof Chats>,
		) {
			current.pending = true;
			current.dirty = false;
			let verified = false;
			try {
				verified = await handle.methods.refreshPendingWakeups(undefined);
			} catch (error) {
				if (coverage === current) ctx.logger.warn("Could not check scheduled wakeups", error);
			}
			if (coverage !== current) return;
			current.pending = false;
			if (verified) {
				clearTimeout(current.expiry);
				current.expiry = undefined;
				current.backoff = FIRST_RETRY_MS;
				wakeupError = undefined;
			} else {
				wakeupError = "Could not check all scheduled wakeups. Running chats are still protected.";
				current.expiry ??= setTimeout(() => {
					current.expiry = undefined;
					void handle.methods.expirePendingWakeups(undefined).catch((error: unknown) => {
						if (coverage === current) ctx.logger.warn("Could not expire stale wakeups", error);
					});
				}, WAKEUP_EXPIRY_MS);
			}
			if (!verified && !current.dirty) {
				current.retry = setTimeout(() => {
					current.retry = undefined;
					void refresh(current, handle);
				}, current.backoff);
				current.backoff = Math.min(current.backoff * 2, MAX_RETRY_MS);
			}
			reconcile();
		}

		function reconcile() {
			const state = chats?.getState();
			if (!ctx.state.enabled || !chats || !state?.ready || !state.connected) {
				stopFollowing();
				wakeupError = undefined;
				setLease(false);
				return;
			}

			const queued = queues?.getState().queues;
			const directories = new Set<string>();
			const pending = new Set<string>();
			let working = false;
			for (const chat of Object.values(state.chats)) {
				if (chat.directory) directories.add(chat.directory);
				const { status, pendingWakeups } = chat.activity;
				const isBusy = status === "busy" || status === "retry";
				if (isBusy || (pendingWakeups ?? 0) > 0) cancelHandoff(chat.id);
				// Only an explicit zero is a wakeup update; expiry clears an unknown count.
				else if (release && pendingWakeups === 0 && previousWakeups.has(chat.id)) {
					handoffs.set(
						chat.id,
						setTimeout(() => {
							handoffs.delete(chat.id);
							reconcile();
						}, WAKEUP_HANDOFF_MS),
					);
				}
				if (pendingWakeups && pendingWakeups > 0) pending.add(chat.id);
				const queue = queued?.[chat.id];
				if (
					isBusy ||
					queue?.sending ||
					(queue && !queue.paused && !queue.editing && queue.items.length > 0)
				) {
					working = true;
				}
			}
			for (const id of handoffs.keys()) {
				if (!state.chats[id]) cancelHandoff(id);
			}
			previousWakeups = pending;
			setLease(working || pending.size > 0 || handoffs.size > 0);

			const current = (coverage ??= {
				directories: new Set(),
				pending: false,
				dirty: true,
				retry: undefined,
				expiry: undefined,
				backoff: FIRST_RETRY_MS,
			});
			if ([...directories].some((dir) => !current.directories.has(dir))) current.dirty = true;
			current.directories = directories;
			if (current.dirty && !current.pending) {
				clearTimeout(current.retry);
				current.retry = undefined;
				void refresh(current, chats);
			}
		}

		return {
			initialState: {
				available: sleepInhibitor !== undefined,
				enabled: false,
				enabledRevision: 0,
				active: false,
				confirmed: store?.get("confirmed") === true,
			},
			methods: {
				setEnabled({ enabled, confirmed, expectedRevision }, caller) {
					if (caller.pluginId !== CHAT_PLUGIN_ID) {
						throw new KernelError("PERMISSION_DENIED", "Only kilo.chat can change Keep Awake.");
					}
					if (!store)
						throw new KernelError("UNAVAILABLE", "Keep Awake is unavailable on this host.");
					// An intervening toggle wins, even if it returned to the original enabled value.
					if (expectedRevision !== undefined && expectedRevision !== ctx.state.enabledRevision)
						return;
					if (enabled === ctx.state.enabled) return;
					if (enabled && !ctx.state.confirmed) {
						if (!confirmed)
							throw new KernelError("PERMISSION_DENIED", "Confirm before enabling Keep Awake.");
						store.set({ confirmed: true });
					}
					nativeError = undefined;
					ctx.update((state) => ({
						...state,
						enabled,
						enabledRevision: state.enabledRevision + 1,
						confirmed: store.get("confirmed"),
					}));
					reconcile();
				},
			},
			start() {
				ctx.context.set("keepAwakeAvailable", sleepInhibitor !== undefined);
				if (!sleepInhibitor) return;
				let stopChats: (() => void) | undefined;
				let stopQueues: (() => void) | undefined;
				ctx.domainObjects.track(Chats, {
					added(handle) {
						chats = handle;
						stopChats = handle.subscribe(reconcile);
						reconcile();
					},
					removed() {
						stopChats?.();
						chats = null;
						reconcile();
					},
				});
				ctx.domainObjects.track(PromptQueues, {
					added(handle) {
						queues = handle;
						stopQueues = handle.subscribe(reconcile);
						reconcile();
					},
					removed() {
						stopQueues?.();
						queues = null;
						reconcile();
					},
				});
				ctx.onDispose(() => {
					stopChats?.();
					stopQueues?.();
					stopFollowing();
					releaseLease();
				});
			},
		};
	});
}
