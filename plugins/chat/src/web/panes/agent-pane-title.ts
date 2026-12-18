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
 * Live display title for an agent pane: its chat's real title when one exists,
 * else undefined so the tab keeps its saved `pane.title` (`Agent`, `Agent 2`, ...).
 * Replaces Kilo's default timestamp placeholder on `pane.title` with the
 * numbered agent label so adopted untitled tabs never show an ISO timestamp.
 */
export function agentPaneTitle(
	chats: ChatsState | null,
	pane: Pick<Pane, "metadata" | "object" | "ordinal" | "title">,
): string | undefined {
	const fallback = DEFAULT_KILO_CHAT_TITLE.test(pane.title.trim())
		? defaultAgentTitle(pane.ordinal)
		: undefined;
	const chatId = paneChatId(pane);
	if (!chatId || !chats?.ready) return fallback;
	const chat = chats.chats[chatId];
	return (chat && chatTitle(chat.title)) || fallback;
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
