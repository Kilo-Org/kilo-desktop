import { createContext, useContext, useLayoutEffect } from "react";

import type { Pane } from "@kilo-desktop/plugin-work-sessions/contracts";
import { useLatestRef } from "@kilo-desktop/ui/hooks/use-latest-ref";

import { isAtOrUnder } from "./explorer/entry-panes.js";

/** One mounted Files pane's document, read live. */
export interface OpenDocument {
	/** The absolute path of the file it shows; null while it shows none. */
	readonly path: () => string | null;
	readonly dirty: () => boolean;
	readonly saving: () => boolean;
	/** Follows a rename of its file to the absolute `path`, keeping unsaved edits. */
	readonly relocate: (path: string) => void;
	/** Asks the person whether the pane may close (unsaved edits); true closes it. */
	readonly confirmClose: () => Promise<boolean>;
}

export interface CloseRequest {
	readonly resolve: (close: boolean) => void;
}

const key = (workSessionId: string, paneId: string) => `${workSessionId}\u0000${paneId}`;

/**
 * The window's mounted Files panes and the documents they show, by session
 * and pane. It is the one place that knows which documents hold unsaved
 * edits, so it answers three questions for the window:
 * - may a pane close (kilo.work-sessions asks the pane kind's `canClose`;
 *   only a dirty document asks the person);
 * - which documents a renamed explorer entry carries along (VS Code's
 *   behaviour: the open file follows the rename with its edits intact);
 * - which unsaved edits a trashed entry would discard (the delete dialog
 *   says so).
 * Panes that aren't kept alive unmount while hidden, so only shown panes can
 * hold unsaved edits; an unmounted pane re-reads its file when it mounts.
 */
export class OpenDocuments {
	readonly #documents = new Map<string, OpenDocument>();

	register(workSessionId: string, paneId: string, document: OpenDocument): () => void {
		const id = key(workSessionId, paneId);
		this.#documents.set(id, document);
		return () => {
			if (this.#documents.get(id) === document) this.#documents.delete(id);
		};
	}

	canClose = ({ workSessionId, pane }: { workSessionId: string; pane: Pane }): Promise<boolean> => {
		const document = this.#documents.get(key(workSessionId, pane.id));
		return document?.dirty() ? document.confirmClose() : Promise.resolve(true);
	};

	/** The session's documents showing the absolute `entry` or a file inside it. */
	under(workSessionId: string, entry: string): OpenDocument[] {
		const prefix = key(workSessionId, "");
		return [...this.#documents].flatMap(([id, document]) => {
			const path = document.path();
			return id.startsWith(prefix) && path !== null && isAtOrUnder(path, entry) ? [document] : [];
		});
	}

	/** {@link under}, only those with unsaved edits. */
	dirtyUnder(workSessionId: string, entry: string): OpenDocument[] {
		return this.under(workSessionId, entry).filter((document) => document.dirty());
	}
}

export const OpenDocumentsContext = createContext<OpenDocuments | null>(null);

/** The window's open documents; null outside a Files runtime. */
export function useOpenDocuments(): OpenDocuments | null {
	return useContext(OpenDocumentsContext);
}

/** Registers the pane's document for as long as it is mounted, always reading the latest `document`. */
export function useOpenDocument(
	workSessionId: string,
	paneId: string,
	document: OpenDocument,
): void {
	const documents = useOpenDocuments();
	const latest = useLatestRef(document);
	useLayoutEffect(() => {
		if (!documents) return;
		return documents.register(workSessionId, paneId, {
			path: () => latest.current.path(),
			dirty: () => latest.current.dirty(),
			saving: () => latest.current.saving(),
			relocate: (path) => latest.current.relocate(path),
			confirmClose: () => latest.current.confirmClose(),
		});
	}, [documents, latest, paneId, workSessionId]);
}
