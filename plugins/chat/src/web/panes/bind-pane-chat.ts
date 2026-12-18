import type { DomainObjectHandle } from "@kilo-desktop/kernel";
import type { Panes } from "@kilo-desktop/plugin-work-sessions/contracts";

import { chatPaneObject } from "../../contracts";

const BIND_PANE_RETRY_DELAYS_MS = [150, 500] as const;

export interface BindPaneOptions {
	readonly retryDelaysMs?: readonly number[];
	readonly wait?: (ms: number) => Promise<void>;
	readonly onFailure?: (error: unknown) => void;
}

function isNotFoundError(error: unknown): boolean {
	return (
		typeof error === "object" && error !== null && "code" in error && error.code === "NOT_FOUND"
	);
}

function defaultWait(ms: number): Promise<void> {
	return new Promise((resolve) => {
		setTimeout(resolve, ms);
	});
}

async function attemptBind(
	panes: Pick<DomainObjectHandle<typeof Panes>, "methods">,
	workSessionId: string,
	paneId: string,
	chatId: string,
	delays: readonly number[],
	wait: (ms: number) => Promise<void>,
	attempt: number,
): Promise<{ readonly ok: true } | { readonly ok: false; readonly error: unknown }> {
	try {
		await panes.methods.update({
			workSessionId,
			paneId,
			object: chatPaneObject(chatId),
		});
		return { ok: true };
	} catch (error) {
		if (isNotFoundError(error) || attempt >= delays.length) {
			return { ok: false, error };
		}
		await wait(delays[attempt]!);
		return attemptBind(panes, workSessionId, paneId, chatId, delays, wait, attempt + 1);
	}
}

/**
 * Persists a newly created chat onto its agent pane, retrying transient write
 * or IPC failures (e.g. a momentary file lock on `panes.json`) so the chat's
 * pointer is not silently lost on restart. Stops immediately when the pane no
 * longer exists.
 */
export async function bindChatToPane(
	panes: Pick<DomainObjectHandle<typeof Panes>, "methods"> | null | undefined,
	workSessionId: string,
	paneId: string,
	chatId: string,
	options: BindPaneOptions = {},
): Promise<boolean> {
	const report =
		options.onFailure ??
		((error: unknown) => {
			console.error("[kilo.chat] Could not link the chat to its pane", error);
		});
	if (!panes) {
		report(new Error("Panes domain object is unavailable."));
		return false;
	}
	const result = await attemptBind(
		panes,
		workSessionId,
		paneId,
		chatId,
		options.retryDelaysMs ?? BIND_PANE_RETRY_DELAYS_MS,
		options.wait ?? defaultWait,
		0,
	);
	if (!result.ok) {
		report(result.error);
		return false;
	}
	return true;
}
