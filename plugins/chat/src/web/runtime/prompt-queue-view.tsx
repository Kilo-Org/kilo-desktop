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

/** A view whose queue controller is attached later, when the runtime makes one. */
export interface AttachablePromptQueueView extends PromptQueueView {
	readonly attach: (controller: MainPromptQueue) => void;
}

const EMPTY_STATE: PromptQueueState = { items: [], paused: false, editingId: undefined };

/**
 * Follows the latest controller the runtime made (`messageQueue.create`), so
 * the view object stays stable while the runtime makes one per thread. All
 * of a pane's controllers read the same chat queue in main.
 *
 * The runtime attaches during render, so a new controller is announced in a
 * microtask rather than while another component renders.
 */
export function createPromptQueueView(): AttachablePromptQueueView {
	const listeners = new Set<() => void>();
	let controller: MainPromptQueue | undefined;
	let stopController: (() => void) | undefined;
	let cached: { controller: MainPromptQueue; version: number; state: PromptQueueState } | undefined;

	const notify = () => {
		for (const listener of listeners) listener();
	};

	const follow = () => {
		stopController?.();
		stopController = controller?.subscribe(notify);
	};

	const getSnapshot = (): PromptQueueState => {
		if (!controller) return EMPTY_STATE;
		const version = controller.getSnapshot();
		if (cached?.controller === controller && cached.version === version) return cached.state;
		const { paused, editingId } = controller.getControlsState();
		const state = { items: controller.listedItems(), paused, editingId };
		cached = { controller, version, state };
		return state;
	};

	return {
		attach(next) {
			if (next === controller) return;
			controller = next;
			if (listeners.size === 0) return;
			follow();
			queueMicrotask(notify);
		},
		subscribe(listener) {
			listeners.add(listener);
			if (listeners.size === 1) follow();
			return () => {
				listeners.delete(listener);
				if (listeners.size > 0) return;
				stopController?.();
				stopController = undefined;
			};
		},
		getSnapshot,
		sendNow: (id) => controller?.adapter.move(id, { lane: "steer" }),
		remove: (id) => controller?.adapter.remove(id),
		pause: () => controller?.pause(),
		resume: () => controller?.resume(),
		reorder: (ids) => controller?.reorder(ids),
		beginEdit: (id) => controller?.beginEdit(id),
		setEditDraft: (text) => controller?.setEditDraft(text),
		getEditDraft: () => controller?.getEditDraft(),
		commitEdit: (id, text) => controller?.commitEdit(id, text) ?? false,
		cancelEdit: () => controller?.cancelEdit(),
	};
}

const PromptQueueViewContext = createContext<PromptQueueView | null>(null);

export const PromptQueueViewProvider: FC<{ view: PromptQueueView; children: ReactNode }> = ({
	view,
	children,
}) => <PromptQueueViewContext value={view}>{children}</PromptQueueViewContext>;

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
