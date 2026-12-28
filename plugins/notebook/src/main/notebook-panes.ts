import path from "node:path";

import { KernelError, type DomainObjectHandle } from "@kilo-desktop/kernel";
import type { Pane, Panes } from "@kilo-desktop/plugin-work-sessions/contracts";

import {
	FILE_ENTITY,
	NOTEBOOK_PANE_KIND,
	NOTEBOOK_PANE_METADATA,
	notebookFileOf,
	notebookIdOf,
	type NotebookOpenFileResult,
	type NotebookSummary,
	type OpenedNotebook,
} from "../contracts/index.js";

export interface NotebookPanesOptions {
	readonly panes: () => DomainObjectHandle<typeof Panes> | null;
	readonly openFile: (path: string) => Promise<NotebookOpenFileResult>;
	readonly createId: () => string;
}

const PANES_UNAVAILABLE = "Panes are unavailable. The sessions plugin may not be loaded.";

const basename = (filePath: string) => filePath.replaceAll("\\", "/").split("/").at(-1) ?? filePath;

const errorMessage = (error: unknown) =>
	error instanceof Error ? error.message : "The notebook file could not be opened.";

function withoutOpenState(metadata: Readonly<Record<string, string>>): Record<string, string> {
	const {
		[NOTEBOOK_PANE_METADATA.openState]: _state,
		[NOTEBOOK_PANE_METADATA.openError]: _error,
		...rest
	} = metadata;
	return rest;
}

function openedNotebook(pane: Pane): OpenedNotebook {
	const notebookId = notebookIdOf(pane);
	const file = notebookFileOf(pane);
	return {
		paneId: pane.id,
		title: pane.title,
		...(notebookId ? { notebookId } : {}),
		...(file ? { path: file } : {}),
	};
}

/**
 * Opens and lists Notebook panes and gives them their notebooks, in main. A
 * pane opened without one gets a new notebook id; a pane opened for a file (an opener, the agent, a
 * handed-over tab) shows `opening` while the runtime opens the file, then
 * the daemon's id for it and the file's name, or `error` and why. Each pane
 * resolves once at a time; asking again while it resolves waits for it.
 */
export class NotebookPanes {
	readonly #options: NotebookPanesOptions;
	readonly #resolving = new Map<string, Promise<Pane>>();

	constructor(options: NotebookPanesOptions) {
		this.#options = options;
	}

	/** The pane with its notebook; throws when the pane is gone or its file can't be opened. */
	resolve(workSessionId: string, paneId: string): Promise<Pane> {
		const key = `${workSessionId}\u0000${paneId}`;
		const pending = this.#resolving.get(key);
		if (pending) return pending;
		const resolving = this.#resolve(workSessionId, paneId).finally(() =>
			this.#resolving.delete(key),
		);
		this.#resolving.set(key, resolving);
		return resolving;
	}

	list(workSessionId: string): NotebookSummary[] {
		const { activePaneId } = this.#panes().getState().byWorkSession[workSessionId] ?? {};
		return this.#notebookPanes(workSessionId).flatMap((pane) => {
			const notebookId = notebookIdOf(pane);
			return notebookId
				? [{ notebookId, title: pane.title, active: pane.id === activePaneId }]
				: [];
		});
	}

	/** Opens a new notebook in the work session. */
	async open(workSessionId: string): Promise<OpenedNotebook> {
		const pane = await this.#panes().methods.open({ workSessionId, kind: NOTEBOOK_PANE_KIND });
		return openedNotebook(await this.resolve(workSessionId, pane.id));
	}

	/** Opens a notebook file in the work session, in the pane already showing it when there is one. */
	async openFile(workSessionId: string, file: string): Promise<OpenedNotebook> {
		const panes = this.#panes();
		if (!path.isAbsolute(file)) {
			throw new KernelError("VALIDATION", "Notebook paths must be absolute.");
		}
		const existing = this.#notebookPanes(workSessionId).find(
			(pane) => notebookFileOf(pane) === file,
		);
		const pane = existing
			? await panes.methods.open({
					workSessionId,
					kind: NOTEBOOK_PANE_KIND,
					paneId: existing.id,
					metadata: existing.metadata,
				})
			: await panes.methods.openObject({ workSessionId, ref: { type: FILE_ENTITY, id: file } });
		if (!pane || pane.kind !== NOTEBOOK_PANE_KIND) {
			throw new KernelError("UNAVAILABLE", "Notebook files can't be opened in a pane here.");
		}
		return openedNotebook(await this.resolve(workSessionId, pane.id));
	}

	/** Where a connected notebook is shown. */
	locate(notebookId: string): { readonly workSessionId: string; readonly pane: Pane } | undefined {
		const byWorkSession = this.#options.panes()?.getState().byWorkSession ?? {};
		for (const [workSessionId, panes] of Object.entries(byWorkSession)) {
			const pane = panes.panes.find(
				(candidate) =>
					candidate.kind === NOTEBOOK_PANE_KIND && notebookIdOf(candidate) === notebookId,
			);
			if (pane) return { workSessionId, pane };
		}
		return undefined;
	}

	#panes(): DomainObjectHandle<typeof Panes> {
		const panes = this.#options.panes();
		if (!panes) throw new KernelError("UNAVAILABLE", PANES_UNAVAILABLE);
		return panes;
	}

	#notebookPanes(workSessionId: string): readonly Pane[] {
		return (
			this.#options
				.panes()
				?.getState()
				.byWorkSession[workSessionId]?.panes.filter((pane) => pane.kind === NOTEBOOK_PANE_KIND) ??
			[]
		);
	}

	#current(workSessionId: string, paneId: string): Pane {
		const pane = this.#notebookPanes(workSessionId).find((candidate) => candidate.id === paneId);
		if (!pane) throw new KernelError("NOT_FOUND", "Notebook pane not found.");
		return pane;
	}

	async #resolve(workSessionId: string, paneId: string): Promise<Pane> {
		const panes = this.#panes();
		const pane = this.#current(workSessionId, paneId);
		if (notebookIdOf(pane)) return pane;
		const file = notebookFileOf(pane);
		if (!file) {
			return panes.methods.update({
				workSessionId,
				paneId,
				metadata: {
					...pane.metadata,
					[NOTEBOOK_PANE_METADATA.notebookId]: this.#options.createId(),
				},
			});
		}

		await panes.methods.update({
			workSessionId,
			paneId,
			title: basename(file),
			metadata: {
				...withoutOpenState(pane.metadata),
				[NOTEBOOK_PANE_METADATA.notebookPath]: file,
				[NOTEBOOK_PANE_METADATA.openState]: "opening",
			},
		});
		let opened: NotebookOpenFileResult;
		try {
			opened = await this.#options.openFile(file);
		} catch (error) {
			const message = errorMessage(error);
			await panes.methods
				.update({
					workSessionId,
					paneId,
					metadata: {
						...withoutOpenState(this.#current(workSessionId, paneId).metadata),
						[NOTEBOOK_PANE_METADATA.openState]: "error",
						[NOTEBOOK_PANE_METADATA.openError]: message,
					},
				})
				.catch(() => undefined);
			throw error instanceof KernelError ? error : new KernelError("BUSINESS", message);
		}
		return panes.methods.update({
			workSessionId,
			paneId,
			title: opened.title,
			metadata: {
				...withoutOpenState(this.#current(workSessionId, paneId).metadata),
				[NOTEBOOK_PANE_METADATA.notebookPath]: opened.path,
				[NOTEBOOK_PANE_METADATA.notebookId]: opened.notebookId,
				[NOTEBOOK_PANE_METADATA.openState]: "ready",
			},
		});
	}
}
