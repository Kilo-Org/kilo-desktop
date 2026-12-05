import { createContext, use, useSyncExternalStore, type FC, type ReactNode } from "react";

import type { PromptQueueItem } from "../../contracts";
import type { MainPromptQueue } from "./main-prompt-queue";

export interface PromptQueueState {
	/** What waits, in send order, including prompts main doesn't list yet. */
	readonly items: readonly PromptQueueItem[];
	readonly paused: boolean;
	/** The item held back for an edit, from any window. */
	readonly editingId: string | undefined;
}

/** A pane's queue bar's handle on its chat's prompt queue in main. */
export interface PromptQueueView {
	readonly subscribe: (listener: () => void) => () => void;
	readonly getSnapshot: () => PromptQueueState;
	/** Stops the turn and sends `id` next. */
	readonly sendNow: (id: string) => void;
	readonly remove: (id: string) => void;
	readonly pause: () => void;
	readonly resume: () => void;
	readonly reorder: (ids: readonly string[]) => void;
	/** Opens an edit of `id`, returning its draft; undefined when it isn't queued. */
	readonly beginEdit: (id: string) => string | undefined;
	readonly setEditDraft: (text: string) => void;
	readonly getEditDraft: () => string | undefined;
	/** False when the edit can't be saved (empty text without attachments). */
	readonly commitEdit: (id: string, text: string) => boolean;
	readonly cancelEdit: () => void;
}

/** A queue bar's view of `queue`, its state kept by identity while it is the same. */
export function promptQueueView(queue: MainPromptQueue): PromptQueueView {
	let cached: { version: number; state: PromptQueueState } | undefined;
	const getSnapshot = (): PromptQueueState => {
		const version = queue.getSnapshot();
		if (cached?.version === version) return cached.state;
		const { paused, editingId } = queue.getControlsState();
		const state = { items: queue.listedItems(), paused, editingId };
		cached = { version, state };
		return state;
	};
	return {
		subscribe: (listener) => queue.subscribe(listener),
		getSnapshot,
		sendNow: (id) => queue.sendNow(id),
		remove: (id) => queue.remove(id),
		pause: () => queue.pause(),
		resume: () => queue.resume(),
		reorder: (ids) => queue.reorder(ids),
		beginEdit: (id) => queue.beginEdit(id),
		setEditDraft: (text) => queue.setEditDraft(text),
		getEditDraft: () => queue.getEditDraft(),
		commitEdit: (id, text) => queue.commitEdit(id, text),
		cancelEdit: () => queue.cancelEdit(),
	};
}

const PromptQueueViewContext = createContext<PromptQueueView | null>(null);

export const PromptQueueViewProvider: FC<{ view: PromptQueueView; children: ReactNode }> = ({
	view,
	children,
}) => <PromptQueueViewContext value={view}>{children}</PromptQueueViewContext>;

const EMPTY_STATE: PromptQueueState = { items: [], paused: false, editingId: undefined };
const subscribeToNothing = () => () => undefined;
const getEmptyState = () => EMPTY_STATE;

/** The pane's prompt queue and its current state; no view outside a provider. */
export function usePromptQueueView(): {
	readonly view: PromptQueueView | null;
	readonly state: PromptQueueState;
} {
	const view = use(PromptQueueViewContext);
	const state = useSyncExternalStore(
		view?.subscribe ?? subscribeToNothing,
		view?.getSnapshot ?? getEmptyState,
		view?.getSnapshot ?? getEmptyState,
	);
	return { view, state };
}
