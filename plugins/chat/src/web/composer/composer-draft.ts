import type { ComposerPrompt, ComposerPromptFile } from "../runtime/chat-actions";
import { attachmentMime, isImageMime, readDataUrl } from "./attachment-files";

export type ComposerAttachmentStatus = "reading" | "ready" | "error";

/** A file in the composer, read (as a data URL) when it is added rather than when it is sent. */
export interface ComposerAttachment {
	readonly id: string;
	readonly name: string;
	readonly kind: "image" | "file";
	readonly mime: string;
	/** The picked or pasted file; absent for one a restored prompt carried. */
	readonly file?: File | undefined;
	/** A data URL, or the file's URI for a restored prompt's; set once read. */
	readonly url?: string | undefined;
	readonly status: ComposerAttachmentStatus;
	readonly error?: string | undefined;
}

export interface ComposerDraftState {
	readonly text: string;
	readonly attachments: readonly ComposerAttachment[];
}

const EMPTY: ComposerDraftState = { text: "", attachments: [] };

const kindOf = (mime: string): ComposerAttachment["kind"] => (isImageMime(mime) ? "image" : "file");

/** Whether `state` holds something a send would send: text, or files that are all read. */
export function canSendDraft(state: ComposerDraftState): boolean {
	if (state.attachments.some((attachment) => attachment.status !== "ready")) return false;
	return state.text.trim().length > 0 || state.attachments.length > 0;
}

export const isDraftEmpty = (state: ComposerDraftState): boolean =>
	state.text.trim().length === 0 && state.attachments.length === 0;

/** The draft as the prompt it sends: its text and its read files. */
export function draftPrompt(state: ComposerDraftState): ComposerPrompt {
	return {
		text: state.text,
		files: state.attachments.flatMap((attachment): ComposerPromptFile[] =>
			attachment.status === "ready" && attachment.url
				? [{ id: attachment.id, name: attachment.name, mime: attachment.mime, url: attachment.url }]
				: [],
		),
	};
}

/**
 * One pane's unsent prompt: its text (chips written in it, see `directive.ts`)
 * and its files. The rich input edits the text and shows what anyone else
 * writes there (a restored prompt, the composer domain's insert, a send
 * emptying it); the attachment tiles, the paste and drop handlers and the
 * Attach action edit the files. Immutable snapshots, so components read it
 * with `useSyncExternalStore`.
 *
 * A file is shown at once while it is read, refused (and shown as failed)
 * when it is neither an image, a PDF nor readable text, and removed by id,
 * so a read that finishes after its tile was removed changes nothing.
 */
export class ComposerDraft {
	#state = EMPTY;
	readonly #listeners = new Set<() => void>();
	readonly #sent = new Set<() => void>();

	readonly subscribe = (listener: () => void): (() => void) => {
		this.#listeners.add(listener);
		return () => {
			this.#listeners.delete(listener);
		};
	};

	readonly getSnapshot = (): ComposerDraftState => this.#state;

	setText(text: string): void {
		if (text !== this.#state.text) this.#set({ ...this.#state, text });
	}

	/** Reads `files` and adds them, in order. */
	addFiles(files: Iterable<File>): void {
		for (const file of files) void this.#addFile(file);
	}

	/** Adds a file a restored prompt carried, as it was sent. */
	addPromptFile(file: ComposerPromptFile): void {
		if (this.#state.attachments.some((attachment) => attachment.id === file.id)) return;
		this.#setAttachments([
			...this.#state.attachments,
			{
				id: file.id,
				name: file.name,
				kind: kindOf(file.mime),
				mime: file.mime,
				url: file.url,
				status: "ready",
			},
		]);
	}

	removeAttachment(id: string): void {
		this.#setAttachments(this.#state.attachments.filter((attachment) => attachment.id !== id));
	}

	clearAttachments(): void {
		if (this.#state.attachments.length > 0) this.#setAttachments([]);
	}

	/** Puts `prompt` in the composer, replacing what it holds. */
	restore(prompt: ComposerPrompt): void {
		this.setText(prompt.text);
		this.clearAttachments();
		for (const file of prompt.files) this.addPromptFile(file);
	}

	/** Empties the composer for a send and tells `onSent` listeners. */
	takeForSend(): ComposerPrompt {
		const prompt = draftPrompt(this.#state);
		this.#set(EMPTY);
		for (const listener of this.#sent) listener();
		return prompt;
	}

	/** Called whenever the composer is emptied by a send. */
	onSent(listener: () => void): () => void {
		this.#sent.add(listener);
		return () => {
			this.#sent.delete(listener);
		};
	}

	async #addFile(file: File): Promise<void> {
		const id = crypto.randomUUID();
		const pending: ComposerAttachment = {
			id,
			name: file.name,
			kind: kindOf(file.type),
			mime: file.type,
			file,
			status: "reading",
		};
		this.#setAttachments([...this.#state.attachments, pending]);
		let next: ComposerAttachment;
		try {
			const mime = await attachmentMime(file);
			next = mime
				? {
						...pending,
						kind: kindOf(mime),
						mime,
						url: await readDataUrl(file, mime),
						status: "ready",
					}
				: {
						...pending,
						status: "error",
						error: `${file.name} is not an image, a PDF, or readable text`,
					};
		} catch (error) {
			next = {
				...pending,
				status: "error",
				error: error instanceof Error ? error.message : "The file couldn't be read.",
			};
		}
		if (!this.#state.attachments.some((attachment) => attachment.id === id)) return;
		this.#setAttachments(
			this.#state.attachments.map((attachment) => (attachment.id === id ? next : attachment)),
		);
	}

	#setAttachments(attachments: readonly ComposerAttachment[]): void {
		this.#set({ ...this.#state, attachments });
	}

	#set(state: ComposerDraftState): void {
		this.#state = state;
		for (const listener of this.#listeners) listener();
	}
}
