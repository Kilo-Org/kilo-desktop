import type { DomainObjectState, PluginSdk } from "@kilo-desktop/kernel";
import { Chats } from "@kilo-desktop/plugin-core/contracts";
import type { Pane, PaneTitleSource } from "@kilo-desktop/plugin-work-sessions/contracts";

import { paneChatId } from "../../contracts";

type ChatsState = DomainObjectState<typeof Chats>;

const DEFAULT_KILO_CHAT_TITLE = /^New session - \d{4}-\d{2}-\d{2}T/;

/** Display label for a chat: its trimmed title, or "New chat" while blank or still Kilo's default timestamp. */
export function chatDisplayTitle(title: string): string {
	const trimmed = title.trim();
	return !trimmed || DEFAULT_KILO_CHAT_TITLE.test(trimmed) ? "New chat" : trimmed;
}

/**
 * Display title for an agent pane: its chat's title, "New chat" for a draft,
 * untitled chat, or Kilo's default timestamp placeholder, or undefined while
 * Chats is unavailable or hasn't listed the chat so the tab keeps its saved
 * `pane.title`.
 */
export function agentPaneTitle(
	chats: ChatsState | null,
	pane: Pick<Pane, "metadata" | "object">,
): string | undefined {
	const chatId = paneChatId(pane);
	if (!chatId) return "New chat";
	if (!chats?.ready) return undefined;
	const chat = chats.chats[chatId];
	if (!chat) return undefined;
	return chatDisplayTitle(chat.title);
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
