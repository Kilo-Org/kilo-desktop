import type { LocalModel, ModelDownload } from "../../contracts/index";

export const modelSourceFilters = [
	{ value: "all", label: "All models" },
	{ value: "catalog", label: "Catalog models" },
	{ value: "imported", label: "Imported models" },
] as const;

export type ModelSourceFilter = (typeof modelSourceFilters)[number]["value"];

export function filterLocalModels(
	models: readonly LocalModel[],
	search: string,
	source: ModelSourceFilter,
): LocalModel[] {
	return models.filter((model) => {
		if (source === "catalog" && !model.catalog) return false;
		if (source === "imported" && model.catalog) return false;
		return matchesSearch(search, [model.name, model.path, model.catalog?.publisher]);
	});
}

/** Downloads always come from a catalog, so the imported filter hides them. */
export function filterDownloads(
	downloads: readonly ModelDownload[],
	search: string,
	source: ModelSourceFilter,
): ModelDownload[] {
	if (source === "imported") return [];
	return downloads.filter((download) =>
		matchesSearch(search, [
			download.name,
			download.modelId,
			download.publisher,
			download.quantization,
		]),
	);
}

function matchesSearch(search: string, values: readonly (string | undefined)[]): boolean {
	const normalizedSearch = search.trim().toLocaleLowerCase();
	if (!normalizedSearch) return true;
	return values.some((value) => value?.toLocaleLowerCase().includes(normalizedSearch));
}
