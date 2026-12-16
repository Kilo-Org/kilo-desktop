import { useSyncExternalStore } from "react";

import type { UnsentMessage } from "../runtime/first-prompt-handover";
import type { PromptSelection } from "../selection/composer-selection";

/**
 * First message sent from the New Session page while a worktree is still being
 * created in the background (or while a newly opened chat loads its first turn).
 * Shown optimistically inside the opened Agent pane until the live transcript
 * takes over, and reused if worktree setup fails and the person clicks Retry.
 */
export interface PendingStart {
	readonly message: UnsentMessage;
	/** The agent, model, and effort selected on the New Session page when sending. */
	readonly selection?: PromptSelection | undefined;
	/** Retries worktree setup, creates the chat, and enqueues `message` in main. */
	readonly retry: () => Promise<void>;
}

const entries = new Map<string, PendingStart>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();
const listeners = new Set<() => void>();

function emit(): void {
	for (const listener of listeners) listener();
}

function clearTimer(workSessionId: string): void {
	const timer = timers.get(workSessionId);
	if (!timer) return;
	clearTimeout(timer);
	timers.delete(workSessionId);
}

export function setPendingStart(
	workSessionId: string,
	entry: PendingStart,
	options?: { readonly ttlMs?: number },
): void {
	clearTimer(workSessionId);
	entries.set(workSessionId, entry);
	if (options?.ttlMs !== undefined) {
		timers.set(
			workSessionId,
			setTimeout(() => clearPendingStart(workSessionId), options.ttlMs),
		);
	}
	emit();
}

export function clearPendingStart(workSessionId: string): void {
	clearTimer(workSessionId);
	if (!entries.delete(workSessionId)) return;
	emit();
}

export function clearAllPendingStarts(): void {
	for (const timer of timers.values()) clearTimeout(timer);
	timers.clear();
	if (entries.size === 0) return;
	entries.clear();
	emit();
}

export function usePendingStart(workSessionId: string): PendingStart | undefined {
	return useSyncExternalStore(
		(listener) => {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
		() => entries.get(workSessionId),
		() => undefined,
	);
}
