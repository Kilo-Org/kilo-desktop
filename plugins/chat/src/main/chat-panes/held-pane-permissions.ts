import type { ChatSummary, PermissionRequest } from "@kilo-desktop/plugin-core/contracts";

import { needsPerson, type ApprovalMode } from "../../contracts";

export interface AutoAnswerContext {
	readonly mode: ApprovalMode;
	readonly signedIn: boolean;
	readonly signInTools: ReadonlySet<string>;
}

/**
 * Mirrors `plugins/chat/src/main/auto-approve/index.ts`: whether main's
 * auto-approver will answer and hold this request rather than leaving it for
 * the person.
 */
export function willAutoAnswerRequest(
	request: Pick<PermissionRequest, "toolKey" | "metadata">,
	context: AutoAnswerContext,
): boolean {
	if (needsPerson(request.metadata)) return false;
	if (context.mode === "auto") return true;
	return !context.signedIn && Boolean(request.toolKey && context.signInTools.has(request.toolKey));
}

export interface HeldPanePermissionsOptions {
	/** Whether auto-approve could answer a newly-asked permission right now. */
	readonly isAutoApproveActive: () => boolean;
	/** Permission ids `AutoApprove` is actively holding. */
	readonly autoApproveHolding: () => readonly string[];
	/** Reads the request to decide whether auto-approve will take it. */
	readonly willAutoAnswer: (chatId: string, permissionId: string) => Promise<boolean>;
	/** Upper bound before a still-pending permission is revealed on the tab. */
	readonly revealAfterMs: number;
	/** Called when an async check or reveal timer changes the hidden set. */
	readonly onChange: () => void;
}

export interface HeldPanePermissions {
	/** Updates holds for the current chats map and returns permission ids to hide from `attention`. */
	sync(chats: Readonly<Record<string, ChatSummary>>): ReadonlySet<string>;
	/** Cancels all reveal timers and clears tracked state. */
	dispose(): void;
}

interface HoldEntry {
	readonly timer: ReturnType<typeof setTimeout>;
}

/**
 * Tracks pending permissions that `ChatPanes` should keep out of a pane tab's
 * `attention` badge while `AutoApprove` reads and answers them.
 *
 * `Chats` publishes `pendingPermissionIds` before `AutoApprove` finishes
 * reading a request's metadata and adding it to `AutoApprove.holding`. Without
 * holding candidates up front when auto-approve is active, every auto-answered
 * permission would flash the Agent/Subagent tab yellow for ~30ms.
 *
 * Invariants:
 * - A permission is only held when `AutoApprove.holding` lists it or when
 *   auto-approve could answer it; manual mode while signed in never holds.
 * - Any request that needs a person (e.g. sandbox escalation, protected config,
 *   skill-shell), fails to read, is released by `AutoApprove.holding` while
 *   still pending, or outlives `revealAfterMs` is immediately promoted to
 *   `shown` so the tab reflects `attention`.
 * - Switching from `auto` to `manual` releases locally-held requests not in
 *   `AutoApprove.holding`.
 */
export function createHeldPanePermissions(
	options: HeldPanePermissionsOptions,
): HeldPanePermissions {
	const held = new Map<string, HoldEntry>();
	const shown = new Set<string>();
	const seenAutoHolding = new Set<string>();
	let disposed = false;

	function dropHold(permissionId: string): void {
		const entry = held.get(permissionId);
		if (!entry) return;
		clearTimeout(entry.timer);
		held.delete(permissionId);
	}

	function reveal(permissionId: string, expected?: HoldEntry): void {
		if (disposed) return;
		const current = held.get(permissionId);
		if (expected && current !== expected) return;
		if (!current) return;
		dropHold(permissionId);
		shown.add(permissionId);
		options.onChange();
	}

	function sync(chats: Readonly<Record<string, ChatSummary>>): ReadonlySet<string> {
		const pending = new Map<string, string>();
		for (const chat of Object.values(chats)) {
			for (const permissionId of chat.activity.pendingPermissionIds) {
				pending.set(permissionId, chat.id);
			}
		}

		for (const id of [...held.keys()]) {
			if (!pending.has(id)) dropHold(id);
		}
		for (const id of [...shown]) {
			if (!pending.has(id)) shown.delete(id);
		}
		for (const id of [...seenAutoHolding]) {
			if (!pending.has(id)) seenAutoHolding.delete(id);
		}

		const autoHolding = new Set(options.autoApproveHolding());
		for (const id of [...seenAutoHolding]) {
			if (!autoHolding.has(id)) {
				seenAutoHolding.delete(id);
				dropHold(id);
				shown.add(id);
			}
		}
		for (const id of autoHolding) {
			if (pending.has(id)) {
				seenAutoHolding.add(id);
				shown.delete(id);
			}
		}

		const active = options.isAutoApproveActive();
		if (!active) {
			for (const id of [...held.keys()]) {
				if (!autoHolding.has(id)) {
					dropHold(id);
					shown.add(id);
				}
			}
		}

		for (const [permissionId, chatId] of pending) {
			if (autoHolding.has(permissionId) || shown.has(permissionId) || held.has(permissionId)) {
				continue;
			}
			if (!active) {
				shown.add(permissionId);
				continue;
			}
			const entry: HoldEntry = {
				timer: setTimeout(() => reveal(permissionId, entry), options.revealAfterMs),
			};
			held.set(permissionId, entry);
			void options.willAutoAnswer(chatId, permissionId).then(
				(willAnswer) => {
					if (!willAnswer) reveal(permissionId, entry);
				},
				() => {
					reveal(permissionId, entry);
				},
			);
		}

		const hidden = new Set<string>(held.keys());
		for (const id of autoHolding) {
			if (pending.has(id)) hidden.add(id);
		}
		return hidden;
	}

	function dispose(): void {
		disposed = true;
		for (const entry of held.values()) clearTimeout(entry.timer);
		held.clear();
		shown.clear();
		seenAutoHolding.clear();
	}

	return { sync, dispose };
}
