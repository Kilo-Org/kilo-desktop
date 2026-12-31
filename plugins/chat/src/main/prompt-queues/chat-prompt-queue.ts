import type { ModelRef } from "@kilo-desktop/plugin-core/contracts";

import {
	isPendingCatalogModelId,
	queuePreview,
	type ChatQueue,
	type PreparedText,
	type QueuedPrompt,
} from "../../contracts";

/** How long a sent prompt may take to start its turn before the queue stops waiting for it. */
export const RUN_START_TIMEOUT_MS = 15_000;

/** A prompt wasn't sent because the folder its chat works in is gone and couldn't be recreated. */
export class MissingFolderError extends Error {}

interface Entry {
	readonly id: string;
	readonly prompt: QueuedPrompt;
	/** Listed as waiting; false while it is being sent. */
	readonly visible: boolean;
}

/** What a chat's queue needs from the rest of main. */
export interface QueueHost {
	readonly send: (prompt: QueuedPrompt) => Promise<void>;
	readonly abort: () => Promise<void>;
	readonly changed: () => void;
}

/**
 * One chat's queue: origin's react-opencode client queue, moved to main. It
 * sends when the chat is known to be idle, one prompt per turn.
 *
 * - `working` is kilo.core's status for the chat; null while unknown (not
 *   ready, or the chat isn't listed), which holds the queue like a turn does.
 * - A prompt sent from idle starts a turn the status hasn't shown yet, so
 *   `awaitingStart` ignores idle reports until the chat is seen working
 *   (or `RUN_START_TIMEOUT_MS` passes): a stale idle must not send the next.
 * - Send now (`steer`) stops the turn and sends its prompt once the chat is
 *   idle, ahead of the rest. A refused send or stop pauses the queue, so
 *   nothing retries without the person.
 * - `paused` holds everything; Stop sets it while something waits.
 * - `folderProblem` says a missing folder caused the pause, until the folder is
 *   back, the queue moves on or a turn starts.
 * - An open edit holds automatic sending and pins its prompt.
 */
export class ChatPromptQueue {
	#entries: Entry[] = [];
	#paused = false;
	#pausedForModelHold = false;
	#heldForModel: ModelRef | undefined;
	#folderProblem: string | undefined;
	#editing: { id: string; draft: string } | null = null;
	#operation: "idle" | "sending" | "cancelling" = "idle";
	#activeId: string | undefined;
	#pendingSteerId: string | undefined;
	#working: boolean | null = null;
	#awaitingStart = false;
	#startTimer: ReturnType<typeof setTimeout> | undefined;

	constructor(private readonly host: QueueHost) {}

	/** Nothing to keep: a queue made again later reads the chat's status afresh. */
	get empty(): boolean {
		// While a sent prompt's turn hasn't shown, a fresh queue would take the
		// stale idle status for real and send the next prompt into that turn.
		return this.#entries.length === 0 && this.#operation === "idle" && !this.#awaitingStart;
	}

	view(): ChatQueue | null {
		const items = this.#entries
			.filter((entry) => entry.visible)
			.map(({ id, prompt }) => ({
				id,
				prompt: queuePreview(prompt),
				text: prompt.text,
				...(prompt.attachmentPreview ? { attachmentPreview: prompt.attachmentPreview } : {}),
			}));
		const paused = this.#paused;
		const sending = this.#operation === "sending" || this.#awaitingStart;
		if (items.length === 0 && !paused && !this.#editing && !sending && !this.#heldForModel) {
			return null;
		}
		return {
			items,
			paused,
			editing: this.#editing,
			sending,
			...(this.#heldForModel ? { heldForModel: this.#heldForModel } : {}),
			...(this.#folderProblem === undefined ? {} : { folderProblem: this.#folderProblem }),
		};
	}

	enqueue(
		id: string,
		prompt: QueuedPrompt,
		options: { steer?: boolean; failed?: boolean; holdForModel?: ModelRef },
	): void {
		if (this.#entries.some((entry) => entry.id === id)) return;
		if (options.holdForModel) this.#heldForModel = options.holdForModel;
		const sendsFromIdle =
			!options.steer &&
			!options.failed &&
			!this.#heldForModel &&
			this.#idle() &&
			this.#operation === "idle";
		this.#entries = [...this.#entries, { id, prompt, visible: true }];
		if (options.failed) this.#paused = true;
		this.#notify();
		if (options.steer && !this.#heldForModel) this.steer(id);
		else if (sendsFromIdle) this.#dispatch(id);
		else this.#advance();
	}

	steer(id: string): void {
		if (this.#heldForModel || this.#operation !== "idle" || id === this.#editing?.id) return;
		if (!this.#entries.some((entry) => entry.id === id)) return;
		if (this.#idle()) {
			this.#dispatch(id);
			return;
		}
		this.#pendingSteerId = id;
		this.#operation = "cancelling";
		this.#activeId = id;
		this.host.abort().then(
			() => {
				this.#operation = "idle";
				this.#activeId = undefined;
				if (this.#idle() && this.#pendingSteerId === id) {
					this.#pendingSteerId = undefined;
					this.#dispatch(id);
					return;
				}
				this.#advance();
			},
			() => {
				this.#operation = "idle";
				this.#activeId = undefined;
				this.#pendingSteerId = undefined;
				this.#paused = true;
				this.#notify();
				this.#advance();
			},
		);
	}

	remove(id: string): void {
		if (id === this.#activeId || id === this.#pendingSteerId) return;
		this.#entries = this.#entries.filter((entry) => entry.id !== id);
		if (id === this.#editing?.id) this.#editing = null;
		this.#notify();
		this.#advance();
	}

	stopped(): void {
		if (this.#entries.some((entry) => entry.visible)) this.#paused = true;
		this.#notify();
	}

	clear(): void {
		this.#entries = [];
		this.#pendingSteerId = undefined;
		this.#editing = null;
		this.#paused = false;
		this.#heldForModel = undefined;
		this.#notify();
	}

	pause(): void {
		if (this.#paused && !this.#pausedForModelHold) return;
		this.#paused = true;
		this.#pausedForModelHold = false;
		this.#notify();
	}

	resume(): void {
		if (!this.#paused || this.#heldForModel) return;
		this.#paused = false;
		this.#pausedForModelHold = false;
		this.#notify();
		this.#advance();
	}

	pauseModelHold(): void {
		if (!this.#heldForModel || this.#paused) return;
		if (this.#entries.some((entry) => entry.visible)) {
			this.#paused = true;
			this.#pausedForModelHold = true;
		} else {
			this.#heldForModel = undefined;
		}
		this.#notify();
	}

	releaseModelHold(model: ModelRef, variant?: string): void {
		const held = this.#heldForModel;
		if (
			!held &&
			!this.#entries.some((e) => isPendingCatalogModelId(e.prompt.model?.modelId ?? ""))
		) {
			return;
		}
		this.#entries = this.#entries.map((entry) => {
			if (!entry.visible) return entry;
			const entryModel = entry.prompt.model;
			const matchesHeld =
				(held &&
					entryModel?.aiProviderId === held.aiProviderId &&
					entryModel.modelId === held.modelId) ||
				Boolean(entryModel && isPendingCatalogModelId(entryModel.modelId));
			if (!matchesHeld) return entry;
			const { variant: _oldVariant, ...withoutVariant } = entry.prompt;
			return {
				...entry,
				prompt: {
					...withoutVariant,
					model,
					...(variant ? { variant } : {}),
				},
			};
		});
		this.#heldForModel = undefined;
		if (this.#pausedForModelHold) {
			this.#paused = false;
			this.#pausedForModelHold = false;
		}
		this.#notify();
		this.#advance();
	}

	folderRestored(): void {
		if (this.#folderProblem === undefined) return;
		this.#folderProblem = undefined;
		this.#notify();
	}

	reorder(ids: readonly string[]): void {
		const waiting = this.#entries.filter((entry) => entry.visible);
		const unlisted = new Map(waiting.map((entry) => [entry.id, entry]));
		const listed: Entry[] = [];
		for (const id of ids) {
			const entry = unlisted.get(id);
			if (!entry) continue;
			listed.push(entry);
			unlisted.delete(id);
		}
		const sorted = [...listed, ...unlisted.values()];
		if (sorted.every((entry, index) => entry === waiting[index])) return;
		let slot = 0;
		this.#entries = this.#entries.map((entry) => (entry.visible ? sorted[slot++]! : entry));
		this.#notify();
	}

	beginEdit(id: string): string | null {
		if (id === this.#editing?.id) return this.#editing.draft;
		if (id === this.#activeId || id === this.#pendingSteerId) return null;
		const entry = this.#waiting(id);
		if (!entry) return null;
		this.#editing = { id, draft: entry.prompt.text };
		this.#notify();
		return entry.prompt.text;
	}

	setEditDraft(text: string): void {
		if (!this.#editing || this.#editing.draft === text) return;
		this.#editing = { ...this.#editing, draft: text };
		this.#notify();
	}

	commitEdit(id: string, text: PreparedText): boolean {
		if (id !== this.#editing?.id) return false;
		const entry = this.#waiting(id);
		if (!entry) return false;
		const prompt: QueuedPrompt = { ...entry.prompt, ...text };
		if (!prompt.text.trim() && prompt.attachmentParts.length === 0) return false;
		this.#entries = this.#entries.map((candidate) =>
			candidate.id === id ? { ...candidate, prompt } : candidate,
		);
		this.#editing = null;
		this.#notify();
		this.#advance();
		return true;
	}

	cancelEdit(): void {
		if (!this.#editing) return;
		this.#editing = null;
		this.#notify();
		this.#advance();
	}

	/** kilo.core's status for the chat; null while unknown. */
	setWorking(working: boolean | null): void {
		if (working === this.#working) return;
		this.#working = working;
		if (working) this.folderRestored();
		if (working !== false) {
			if (working && this.#awaitingStart) {
				this.#stopAwaitingStart();
				this.#notify();
			}
			return;
		}
		if (this.#awaitingStart || this.#operation === "cancelling") return;
		const steered = this.#pendingSteerId;
		if (steered && this.#operation === "idle") {
			this.#pendingSteerId = undefined;
			this.#dispatch(steered);
			return;
		}
		this.#advance();
	}

	dispose(): void {
		clearTimeout(this.#startTimer);
	}

	#idle(): boolean {
		return this.#working === false && !this.#awaitingStart;
	}

	#waiting(id: string): Entry | undefined {
		return this.#entries.find((entry) => entry.visible && entry.id === id);
	}

	#advance(): void {
		if (this.#operation !== "idle" || !this.#idle()) return;
		if (this.#paused || this.#editing || this.#heldForModel) return;
		const head = this.#entries[0];
		if (head) this.#dispatch(head.id);
	}

	#dispatch(id: string): void {
		const entry = this.#entries.find((candidate) => candidate.id === id);
		if (!entry || this.#operation !== "idle") return;
		this.#operation = "sending";
		this.#activeId = id;
		this.#folderProblem = undefined;
		this.#awaitingStart = true;
		clearTimeout(this.#startTimer);
		this.#startTimer = setTimeout(() => {
			this.#stopAwaitingStart();
			this.#notify();
			this.#advance();
		}, RUN_START_TIMEOUT_MS);
		this.#entries = this.#entries.map((candidate) =>
			candidate.id === id ? { ...candidate, visible: false } : candidate,
		);
		this.#notify();
		this.host.send(entry.prompt).then(
			() => {
				this.#entries = this.#entries.filter((candidate) => candidate.id !== id);
				this.#operation = "idle";
				this.#activeId = undefined;
				this.#notify();
				this.#advance();
			},
			(error: unknown) => {
				this.#operation = "idle";
				this.#activeId = undefined;
				this.#stopAwaitingStart();
				this.#paused = true;
				if (error instanceof MissingFolderError) this.#folderProblem = error.message;
				this.#entries = this.#entries.map((candidate) =>
					candidate.id === id ? { ...candidate, visible: true } : candidate,
				);
				this.#notify();
			},
		);
	}

	#stopAwaitingStart(): void {
		this.#awaitingStart = false;
		clearTimeout(this.#startTimer);
		this.#startTimer = undefined;
	}

	#notify(): void {
		if (this.#entries.length === 0) {
			this.#paused = false;
			this.#heldForModel = undefined;
			this.#folderProblem = undefined;
		}
		this.host.changed();
	}
}
