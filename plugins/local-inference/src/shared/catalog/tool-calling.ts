import type { LocalModel, ModelCatalogEntry } from "../../contracts";

/**
 * True when a model downloaded from a catalog cannot call tools, so its
 * "Coding tools and instructions" stays off. The capability saved at download
 * wins; older downloads fall back to the catalog's current entry. Imported
 * files and unknown capabilities never lock the setting.
 */
export function lacksToolCalling(
	model: Pick<LocalModel, "catalog">,
	catalogEntry?: Pick<ModelCatalogEntry, "capabilities">,
): boolean {
	if (!model.catalog) return false;
	return (model.catalog.toolCalling ?? catalogEntry?.capabilities.toolCalling) === false;
}
