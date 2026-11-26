import { useCatalogAccess } from "./use-catalog-access";

/** The catalog page's description, naming the account the catalog comes from when known. */
export function useModelCatalogDescription(): string {
	const { title } = useCatalogAccess();
	return title === null
		? "Browse models and add them to your local model server."
		: `Browse models from ${title} and add them to your local model server.`;
}
