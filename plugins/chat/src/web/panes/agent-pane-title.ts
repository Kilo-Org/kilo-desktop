import type { DomainObjectState, PluginSdk } from "@kilo-desktop/kernel";
import { Chats } from "@kilo-desktop/plugin-core/contracts";
import type { Pane, PaneTitleSource } from "@kilo-desktop/plugin-work-sessions/contracts";

import { paneChatId } from "../../contracts";

type ChatsState = DomainObjectState<typeof Chats>;

const DEFAULT_KILO_CHAT_TITLE = /^New session - \d{4}-\d{2}-\d{2}T/;

export function defaultAgentTitle(ordinal: number): string {
	return ordinal > 1 ? `Agent ${ordinal}` : "Agent";
}

/** Real chat title, or undefined while blank or still Kilo's default timestamp. */
export function chatTitle(title: string): string | undefined {
	const trimmed = title.trim();
	return !trimmed || DEFAULT_KILO_CHAT_TITLE.test(trimmed) ? undefined : trimmed;
}

/**
 * Display title for an agent pane: its chat's real title when one exists, or
 * undefined to keep its numbered fallback (`Agent`, `Agent 2`, ...). An
 * untitled pane whose saved `pane.title` is Kilo's timestamp placeholder falls
 * back to its numbered agent label instead of showing the timestamp.
 */
export function agentPaneTitle(
	chats: ChatsState | null,
	pane: Pick<Pane, "metadata" | "object" | "ordinal" | "title">,
): string | undefined {
	const chatId = paneChatId(pane);
	if (!chatId) return undefined;
	if (!chats?.ready) return undefined;
	const chat = chats.chats[chatId];
	if (!chat) return undefined;
	return (
		chatTitle(chat.title) ??
		(DEFAULT_KILO_CHAT_TITLE.test(pane.title.trim()) ? defaultAgentTitle(pane.ordinal) : undefined)
	);
}

/** Live `PaneTitleSource` for agent panes, backed by `kilo.core/chats` with zero persistence writes. */
export function createAgentPaneTitleSource(
	sdk: Pick<PluginSdk, "domainObjects" | "onDispose">,
): PaneTitleSource {
	const listeners = new Set<() => void>();
	const notify = () => {
		for (const listener of listeners) listener();
	};
	let stopState: (() => void) | undefined;
	sdk.onDispose(
		sdk.domainObjects.track(Chats, {
			added: (handle) => {
				stopState?.();
				stopState = handle.subscribe(notify);
				notify();
			},
			removed: () => {
				stopState?.();
				stopState = undefined;
				notify();
			},
		}),
	);
	sdk.onDispose(() => stopState?.());
	return {
		get: (pane) => agentPaneTitle(sdk.domainObjects.get(Chats)?.getState() ?? null, pane),
		subscribe(listener) {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
	};
}
