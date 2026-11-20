import type { QueryClient } from "@tanstack/react-query";

import { EXTERNAL_EDITORS, type ExternalEditorId } from "../../contracts/models.js";
import { documentsUnavailable, type DocumentsHandle } from "../documents.js";

/**
 * The editors installed on this machine, listed once by main (found on PATH)
 * and cached for the window: the file header's "open in" button and the
 * "Open with" resource action share the cache.
 */
export const EXTERNAL_EDITORS_QUERY_KEY = ["kilo.files", "external-editors"] as const;

type EditorsList = { readonly editors: readonly ExternalEditorId[] };

export function externalEditorsQuery(documents: DocumentsHandle | null) {
	return {
		queryKey: EXTERNAL_EDITORS_QUERY_KEY,
		queryFn: (): Promise<EditorsList> =>
			documents?.methods.listExternalEditors(undefined) ?? documentsUnavailable(),
		staleTime: Number.POSITIVE_INFINITY,
		gcTime: 5 * 60_000,
	};
}

/** The cached installed editors, in `EXTERNAL_EDITORS` order; undefined until listed. */
export function cachedInstalledEditors(queries: QueryClient): ExternalEditorId[] | undefined {
	const listed = queries.getQueryData<EditorsList>(EXTERNAL_EDITORS_QUERY_KEY);
	return listed ? installedInOrder(listed.editors) : undefined;
}

/** Installed editors in `EXTERNAL_EDITORS` order. */
export function installedInOrder(installed: readonly ExternalEditorId[]): ExternalEditorId[] {
	const ids = new Set(installed);
	return EXTERNAL_EDITORS.filter(({ id }) => ids.has(id)).map(({ id }) => id);
}

export function externalEditorLabel(editor: ExternalEditorId): string {
	return EXTERNAL_EDITORS.find(({ id }) => id === editor)?.label ?? editor;
}
