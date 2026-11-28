import type { DomainObjectHandle } from "@kilo-desktop/kernel";

import type { PromptQueues } from "../../contracts";
import { ComposerDraft, canSendDraft } from "../composer/composer-draft";
import type { ComposerPrompt } from "./chat-actions";
import type { ChatServices } from "./chat-services";
import { createMainPromptQueue, type MainPromptQueue } from "./main-prompt-queue";
import { createPromptSender, type PromptOptions } from "./prompt-options";
import { promptQueueView, type PromptQueueView } from "./prompt-queue-view";
import type { ChatDraft, ChatStore } from "./store/chat-store";
import type { ChatSession, KiloPromptSender, PromptMessagePart } from "./store/types";

export interface CreatedChat {
	readonly id: string;
	readonly directory: string | null;
	/** The work session the chat was created in, when the creator knows it. */
	readonly workSessionId?: string;
}

/** What a pane's thread reads when it sends, through the latest render's options. */
export interface ChatThreadOptions extends Omit<PromptOptions, "getSystem"> {
	readonly getSystem: (chatId: string) => Promise<string | undefined>;
	/** Creates the draft's chat on its first send. */
	readonly createChat: () => Promise<CreatedChat>;
	/** Creating the draft's chat failed; the message went back to the composer. */
	readonly onCreateFailed?: (error: unknown) => void;
	/** The thread's chat once it is known (a draft's after its first send). */
	readonly onChatId?: (chatId: string) => void;
	readonly promptQueues: DomainObjectHandle<typeof PromptQueues> | null;
	/** Whether kilo.core reports the chat working. */
	readonly chatWorking: (chatId: string) => boolean;
}

/** Whether the session shows a turn running (or being stopped, or reverted). */
export function isSessionRunning(session: ChatSession | undefined): boolean {
	if (!session) return false;
	const { running, runState } = session.status;
	return (
		running ||
		runState.type === "streaming" ||
		runState.type === "cancelling" ||
		runState.type === "reverting"
	);
}

/** A prompt's parts as the store sends and shows them: its text, then its files. */
export function promptParts(prompt: ComposerPrompt): PromptMessagePart[] {
	const files = prompt.files.map((file): PromptMessagePart =>
		file.mime.startsWith("image/")
			? ({
					type: "image",
					image: file.url,
					filename: file.name,
					contentType: file.mime,
				} as PromptMessagePart)
			: { type: "file", data: file.url, mimeType: file.mime, filename: file.name },
	);
	return prompt.text ? [{ type: "text", text: prompt.text }, ...files] : files;
}

/**
 * One pane's thread over the window's `ChatStore`: the chat it shows, its
 * composer's draft, and how it sends, stops and queues.
 *
 * - A thread opens its chat, or starts as a draft (no chat) whose first send
 *   creates the chat (`createChat`). The draft's messages are held by the
 *   store (`ChatStore.createDraft`) and sent from there once the chat
 *   exists, so a pane closed meanwhile (the New Session page) doesn't lose
 *   them. Creating fails: the message goes back to the composer.
 * - Every send goes through the chat's queue in main (`createMainPromptQueue`):
 *   sent at once when nothing is in the way, else queued there. Stopping a
 *   turn tells main, which pauses the queue.
 * - Prompts carry what the pane's options say at send time (agent, model,
 *   system prompt, mentions and slash commands; `createPromptSender`).
 * - The chat the thread shows changes once at most (a draft's first send)
 *   and is read with `subscribe` / `getSessionId`.
 */
export class ChatThreadController {
	readonly composer = new ComposerDraft();
	readonly queue: MainPromptQueue;
	readonly queueView: PromptQueueView;
	readonly #store: ChatStore;
	readonly #draft: ChatDraft;
	readonly #sender: KiloPromptSender;
	readonly #options: () => ChatThreadOptions;
	readonly #listeners = new Set<() => void>();
	#sessionId: string | null;
	#creating: Promise<CreatedChat> | undefined;
	#attached = true;

	constructor(services: ChatServices, chatId: string | null, options: () => ChatThreadOptions) {
		this.#store = services.store;
		this.#options = options;
		this.#sessionId = chatId;
		this.#draft = services.store.createDraft();
		this.#sender = createPromptSender(services.client, {
			getSystem: (id) => options().getSystem(id),
			getAgent: () => options().getAgent?.(),
			getModel: () => options().getModel?.(),
			getVariant: () => options().getVariant?.(),
			getKnownCommandNames: () => options().getKnownCommandNames?.() ?? [],
			prepareModel: async (model) => {
				await options().prepareModel?.(model);
			},
			resolveParts: async (parts) => (await options().resolveParts?.(parts)) ?? parts,
			// A first message sent after its pane was gone reports to no one: the
			// person has moved on (the New Session page would open its session).
			onPrompted: (id) => {
				if (this.#attached) options().onPrompted?.(id);
			},
			onPromptFailed: (id) => {
				if (this.#attached) options().onPromptFailed?.(id);
			},
		});
		this.queue = createMainPromptQueue({
			queue: () => options().promptQueues,
			chatId: () => this.#sessionId,
			chatWorking: () => !!this.#sessionId && options().chatWorking(this.#sessionId),
			threadRunning: () => this.isRunning(),
			prompt: () => {
				const current = options();
				return {
					getSystem: current.getSystem,
					...(current.getAgent ? { getAgent: current.getAgent } : {}),
					...(current.getModel ? { getModel: current.getModel } : {}),
					...(current.getVariant ? { getVariant: current.getVariant } : {}),
					...(current.getKnownCommandNames
						? { getKnownCommandNames: current.getKnownCommandNames }
						: {}),
					...(current.resolveParts ? { resolveParts: current.resolveParts } : {}),
				};
			},
			onError: (error) => console.error("[kilo.chat] Sending a prompt", error),
		});
		this.queue.setDriver({ send: (prompt) => this.#sendNow(prompt) });
		this.queueView = promptQueueView(this.queue);
	}

	readonly subscribe = (listener: () => void): (() => void) => {
		this.#listeners.add(listener);
		return () => {
			this.#listeners.delete(listener);
		};
	};

	/** The chat the thread shows; null for a draft. */
	readonly getSessionId = (): string | null => this.#sessionId;

	/** A pane shows the thread (again). */
	attach(): void {
		this.#attached = true;
	}

	/** Nothing shows the thread; what it already sent still goes, unreported. */
	detach(): void {
		this.#attached = false;
	}

	isRunning(): boolean {
		return this.#sessionId ? isSessionRunning(this.#store.getSession(this.#sessionId)) : false;
	}

	/** Sends `prompt` as the person, or queues it while the chat works. */
	send(prompt: ComposerPrompt): Promise<void> {
		return this.queue.send(prompt);
	}

	/** Sends what the composer holds, emptying it; false when it holds nothing to send. */
	sendComposer(): boolean {
		if (!canSendDraft(this.composer.getSnapshot())) return false;
		void this.send(this.composer.takeForSend());
		return true;
	}

	/** Stops the running turn; main pauses the chat's queue. */
	async cancel(): Promise<void> {
		const sessionId = this.#sessionId;
		if (!sessionId) return;
		this.queue.stopped();
		await this.#store.cancel(sessionId);
	}

	async #sendNow(prompt: ComposerPrompt): Promise<void | "returned-to-composer"> {
		const parts = promptParts(prompt);
		if (this.#sessionId) {
			await this.#store.send(this.#sessionId, parts, {}, this.#sender);
			return;
		}
		const sent = this.#draft.hold(parts, {}, this.#sender);
		sent.catch(() => undefined);
		try {
			await this.#createChat();
		} catch (error) {
			this.#options().onCreateFailed?.(error);
			this.#returnToComposer(prompt);
			return "returned-to-composer";
		}
		await sent;
	}

	#createChat(): Promise<CreatedChat> {
		this.#creating ??= (async () => {
			this.#draft.creating();
			try {
				const chat = await this.#options().createChat();
				this.#draft.created(chat.id);
				this.#sessionId = chat.id;
				for (const listener of this.#listeners) listener();
				this.#options().onChatId?.(chat.id);
				return chat;
			} catch (error) {
				this.#creating = undefined;
				this.#draft.failed(error);
				throw error;
			}
		})();
		return this.#creating;
	}

	/** A message that was never sent goes back to the composer, before what it holds now. */
	#returnToComposer(prompt: ComposerPrompt): void {
		const { text } = this.composer.getSnapshot();
		if (prompt.text && text !== prompt.text && !text.startsWith(`${prompt.text}\n`)) {
			this.composer.setText(text ? `${prompt.text}\n${text}` : prompt.text);
		}
		for (const file of prompt.files) this.composer.addPromptFile(file);
	}
}
