import type {
	AppendMessage,
	AssistantRuntime,
	Attachment,
	CompleteAttachment,
} from "@assistant-ui/react";
import { useOpenCodeRuntime } from "@kilo-desktop/react-opencode";
import { useEffect, useRef, useState, type RefObject } from "react";

import { useDomainObject } from "@kilo-desktop/kernel/web";
import { Chats } from "@kilo-desktop/plugin-core/contracts";
import { useLatestRef } from "@kilo-desktop/ui/hooks/use-latest-ref";

import { PromptQueues } from "../../contracts";
import { KiloAttachmentAdapter } from "./attachment-adapter";
import {
	createChatBackend,
	draftText,
	type ChatBackend,
	type ChatBackendOptions,
} from "./chat-backend";
import { createMainPromptQueue } from "./main-prompt-queue";
import { createPromptQueueView, type PromptQueueView } from "./prompt-queue-view";
import type { QueuePromptOptions } from "./queued-prompt";

const isWorking = (status: string | undefined) => status === "busy" || status === "retry";

export interface ChatRuntimeOptions extends Omit<ChatBackendOptions, "getSystem"> {
	/** The chat to open; absent for a draft. */
	readonly chatId: string | null;
	readonly getSystem: NonNullable<ChatBackendOptions["getSystem"]>;
	/** The thread's chat id once it is known (a draft's after its first send). */
	readonly onChatId?: (chatId: string | undefined) => void;
	/**
	 * For a thread whose unmount is final (the New Session page's): a draft's
	 * first message, which the window's chat store sends once its chat exists,
	 * that fails to send after the thread unmounted goes to the work
	 * session's draft through `keepDraft`.
	 */
	readonly firstPromptHandover?: {
		readonly keepDraft: (workSessionId: string, text: string) => void;
	};
}

function queuePromptOptions(current: ChatRuntimeOptions): QueuePromptOptions {
	return {
		getSystem: current.getSystem,
		...(current.getAgent ? { getAgent: current.getAgent } : {}),
		...(current.getModel ? { getModel: current.getModel } : {}),
		...(current.getVariant ? { getVariant: current.getVariant } : {}),
		...(current.getKnownCommandNames ? { getKnownCommandNames: current.getKnownCommandNames } : {}),
		...(current.resolveParts ? { resolveParts: current.resolveParts } : {}),
	};
}

/** The runtime's backend over `services`, calling the latest options through `latest`. */
const isComplete = (attachment: Attachment): attachment is CompleteAttachment =>
	attachment.status.type === "complete";

/**
 * Notes each composer draft with something in it: the send empties the
 * composer before the runtime asks for the chat, so while the chat is
 * requested the last one noted is the message being sent. (Kilo's attachments
 * are complete once added, so a send never waits on them.)
 */
function followDraft(runtime: AssistantRuntime, backend: ChatBackend) {
	const composer = runtime.thread.composer;
	const noteCurrent = () => {
		const { text, attachments } = composer.getState();
		if (!text.trim() && attachments.length === 0) return;
		backend.threads.noteDraft({
			role: "user",
			content: text ? [{ type: "text", text }] : [],
			attachments: attachments.filter(isComplete),
		} as unknown as AppendMessage);
	};
	noteCurrent();
	return composer.subscribe(noteCurrent);
}

function chatRuntimeBackend(
	services: ChatRuntimeOptions["services"],
	latest: RefObject<ChatRuntimeOptions>,
): ChatBackend {
	// A first message sent after its thread was gone reports to no one: the
	// person has moved on (the New Session page would open its session).
	const handedOver = () => !backend.threads.draft.attached;
	const backend = createChatBackend({
		services,
		createChat: () => latest.current.createChat(),
		onOrphanedFirstMessage: (chat, parts) => {
			const text = draftText(parts);
			if (chat.workSessionId && text) {
				latest.current.firstPromptHandover?.keepDraft(chat.workSessionId, text);
			}
		},
		onCreateFailed: (error) => latest.current.onCreateFailed?.(error),
		getSystem: (chatId) => latest.current.getSystem(chatId),
		getAgent: () => latest.current.getAgent?.(),
		getModel: () => latest.current.getModel?.(),
		getVariant: () => latest.current.getVariant?.(),
		getKnownCommandNames: () => latest.current.getKnownCommandNames?.() ?? [],
		prepareModel: async (model) => {
			await latest.current.prepareModel?.(model);
		},
		resolveParts: async (parts) => (await latest.current.resolveParts?.(parts)) ?? parts,
		onPrompted: (chatId) => {
			if (!handedOver()) latest.current.onPrompted?.(chatId);
		},
		onPromptFailed: (chatId) => {
			if (!handedOver()) latest.current.onPromptFailed?.(chatId);
		},
	});
	return backend;
}

/**
 * One pane's transcript runtime over react-opencode, fed from the window's
 * chat store (so panes showing the same chat share its state). The backend
 * is made once (callbacks are read through a ref) so a re-render never swaps
 * the runtime's registry; a different chat remounts the hook's owner
 * instead. Its prompt queue is the chat's queue in main
 * (`createMainPromptQueue`), so it outlives the runtime.
 */
export function useChatRuntime(options: ChatRuntimeOptions): AssistantRuntime {
	return useChatRuntimeWithQueue(options).runtime;
}

export interface ChatRuntimeWithQueue {
	readonly runtime: AssistantRuntime;
	/** The chat's prompt queue for the composer's queue bar (`PromptQueueViewProvider`). */
	readonly queue: PromptQueueView;
}

/** `useChatRuntime`, with a stable handle on the runtime's prompt queue. */
export function useChatRuntimeWithQueue(options: ChatRuntimeOptions): ChatRuntimeWithQueue {
	const latest = useLatestRef(options);
	const queue = useDomainObject(PromptQueues);
	const conversations = useDomainObject(Chats);
	const domains = useLatestRef({ queue, conversations });
	// One backend per services: a new one would swap the runtime's registry.
	const [owned, setOwned] = useState(() => ({
		services: options.services,
		backend: chatRuntimeBackend(options.services, latest),
	}));
	if (owned.services !== options.services) {
		setOwned({
			services: options.services,
			backend: chatRuntimeBackend(options.services, latest),
		});
	}
	const backend = owned.backend;
	const [adapters] = useState(() => ({ attachments: new KiloAttachmentAdapter() }));
	const [initialChatId] = useState(options.chatId);
	const threadChatId = useRef(initialChatId);
	const [queueView] = useState(createPromptQueueView);
	const createQueue = () => {
		const controller = createMainPromptQueue({
			queue: () => domains.current.queue,
			chatId: () => threadChatId.current,
			chatWorking: () => {
				const chatId = threadChatId.current;
				const chats = domains.current.conversations?.getState().chats;
				return !!chatId && isWorking(chats?.[chatId]?.activity.status);
			},
			prompt: () => queuePromptOptions(latest.current),
			onError: (error) => console.error("[kilo.chat] Queued prompt", error),
		});
		queueView.attach(controller);
		return controller;
	};
	const runtime = useOpenCodeRuntime({
		backend,
		...(initialChatId ? { initialSessionId: initialChatId } : {}),
		onThreadIdChange: (chatId) => {
			if (chatId) threadChatId.current = chatId;
			latest.current.onChatId?.(chatId);
		},
		messageQueue: {
			cancelBehavior: "pause",
			userControls: true,
			create: createQueue,
		},
		adapters,
	});
	// Only for a thread whose unmount is final: a runtime a hidden Activity
	// keeps still sends its draft's first message, which would then go twice.
	const handsOver = useState(() => options.firstPromptHandover !== undefined)[0];
	useEffect(() => {
		if (!handsOver) return;
		backend.threads.draft.attach();
		const stop = followDraft(runtime, backend);
		return () => {
			stop();
			backend.threads.draft.detach();
		};
	}, [backend, handsOver, runtime]);
	return { runtime, queue: queueView };
}
