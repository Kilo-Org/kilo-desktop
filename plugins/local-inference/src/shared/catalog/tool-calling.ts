import type { LocalModel, ModelCatalogEntry } from "../../contracts";

/**
 * True when a model downloaded from a catalog cannot call tools, so its
 * "Coding tools and instructions" stays off. The catalog's current entry, the
 * freshest answer, wins when it lists the model (even as unknown); otherwise
 * the answer last saved on the model counts. Imported files and unknown
 * capabilities never lock the setting.
 */
export function lacksToolCalling(
	model: Pick<LocalModel, "catalog">,
	catalogEntry?: Pick<ModelCatalogEntry, "capabilities">,
): boolean {
	if (!model.catalog) return false;
	const toolCalling = catalogEntry
		? catalogEntry.capabilities.toolCalling
		: model.catalog.toolCalling;
	return toolCalling === false;
}
