import { DialogDescription, DialogHeader, DialogTitle } from "@kilo-desktop/ui/components/dialog";
import { Tabs, TabsList, TabsTrigger } from "@kilo-desktop/ui/components/tabs";

import { useCatalogAccess, useCatalogs } from "./use-catalog-access";

/**
 * The catalog dialog's title and description, naming the catalog's account
 * when known — unless several catalogs are offered, where the tabs name it.
 */
export function ModelCatalogDialogHeader({ source }: { source?: string | undefined }) {
	const { title } = useCatalogAccess(source);
	const several = useCatalogs().length > 1;
	return (
		<DialogHeader className="px-4 pt-4 pr-3 pb-6 text-left">
			<DialogTitle>Local Model Catalog</DialogTitle>
			<DialogDescription className="text-sm leading-tight">
				{title === null || several
					? "Browse models and add them to your local model server."
					: `Browse models from ${title} and add them to your local model server.`}
			</DialogDescription>
		</DialogHeader>
	);
}

/** One tab per contributed catalog, sized like the catalog's search input; nothing with one catalog. */
export function ModelCatalogSourceTabs({
	source,
	onSourceChange,
}: {
	source?: string | undefined;
	onSourceChange: (source: string) => void;
}) {
	const catalogs = useCatalogs();
	const { source: activeSource } = useCatalogAccess(source);
	if (catalogs.length < 2 || activeSource === null) return null;
	return (
		<Tabs
			value={activeSource}
			onValueChange={(value) => onSourceChange(String(value))}
			className="shrink-0"
		>
			<TabsList className="h-7! p-0.5" data-qa-id="model-catalog-sources">
				{catalogs.map((catalog) => (
					<TabsTrigger
						key={catalog.source}
						value={catalog.source}
						className="px-2"
						data-qa-id={`model-catalog-source-${catalog.source}`}
					>
						{catalog.title}
					</TabsTrigger>
				))}
			</TabsList>
		</Tabs>
	);
}
