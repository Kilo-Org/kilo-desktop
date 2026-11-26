import { useDeferredValue, useEffect, useRef, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import {
	BinaryIcon,
	EyeIcon,
	ListFilterIcon,
	MessageCircleIcon,
	SearchIcon,
	WrenchIcon,
	type LucideIcon,
} from "lucide-react";

import {
	InputGroup,
	InputGroupAddon,
	InputGroupInput,
} from "@kilo-desktop/ui/components/input-group";
import { Button } from "@kilo-desktop/ui/components/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuGroup,
	DropdownMenuLabel,
	DropdownMenuRadioGroup,
	DropdownMenuRadioItem,
	DropdownMenuTrigger,
} from "@kilo-desktop/ui/components/dropdown-menu";
import { Collapsible, CollapsibleContent } from "@kilo-desktop/ui/components/collapsible";
import { SummaryCard } from "@kilo-desktop/ui/components/summary-card";
import { toast } from "@kilo-desktop/ui/components/sonner";
import { Tooltip, TooltipContent, TooltipTrigger } from "@kilo-desktop/ui/components/tooltip";
import { scrollIntoNearestView } from "@kilo-desktop/ui/lib/scroll-into-view";
import { cn } from "@kilo-desktop/ui/lib/utils";

import type {
	LocalInferenceHardwareProfile,
	ModelCatalogCapabilities,
	ModelCatalogEntry,
} from "../../contracts/index";
import { hasRecommendationQuantization } from "../../shared/catalog/model-compatibility";
import {
	sortCatalogModels,
	type CatalogModelEvaluation,
	type CatalogSort,
} from "../../shared/catalog/model-recommendations";
import {
	ModelCatalogEmpty,
	ModelCatalogError,
	ModelCatalogLoading,
	ModelCatalogNoResults,
	ModelCatalogSignIn,
} from "./CatalogStates";
import { ModelCatalogListFrame } from "./ModelCatalogListFrame";
import { ModelPerformance } from "./ModelPerformance";
import { ModelRecommendations } from "./ModelRecommendations";
import { getPublisherDisplayName, ModelPublisherIcon } from "./ModelPublisherIcon";
import { catalogListQueryOptions } from "./catalog-query";
import { localInferenceQueryOptions, useLocalInference } from "../local-inference";
import { useCatalogAccess } from "./use-catalog-access";

const defaultCatalogSort: CatalogSort = "newest";

const catalogSortOptions = [
	{ label: "Newest", value: "newest" },
	{ label: "Estimated performance", value: "best-fit" },
	{ label: "Fastest", value: "fastest" },
	{ label: "Largest", value: "parameters-desc" },
	{ label: "Smallest", value: "parameters-asc" },
] as const satisfies ReadonlyArray<{ label: string; value: CatalogSort }>;

const modelCapabilityIndicators = [
	{ id: "chat", label: "Chat", icon: MessageCircleIcon },
	{ id: "toolCalling", label: "Tool calling", icon: WrenchIcon },
	{ id: "vision", label: "Vision", icon: EyeIcon },
	{ id: "embedding", label: "Embedding", icon: BinaryIcon },
] as const satisfies ReadonlyArray<{
	id: keyof ModelCatalogCapabilities;
	label: string;
	icon: LucideIcon;
}>;

/**
 * The catalog: recommendations, then the searchable table. Choosing a model
 * expands its row to show `renderDetail` beneath it; choosing it again (or
 * `onSelectModel(undefined)`) collapses it.
 */
export function LocalModelCatalog({
	onSelectModel,
	selectedModelId,
	renderDetail,
}: {
	onSelectModel: (model: ModelCatalogEntry | undefined) => void;
	selectedModelId?: string | undefined;
	renderDetail?: ((model: ModelCatalogEntry) => ReactNode) | undefined;
}) {
	const client = useLocalInference();
	const [search, setSearch] = useState("");
	const deferredSearch = useDeferredValue(search);
	const catalogAccess = useCatalogAccess();
	const catalog = useQuery(catalogListQueryOptions(client, catalogAccess));
	const hardware = useQuery({
		...localInferenceQueryOptions(client, "hardwareProfile"),
		retry: false,
		staleTime: Number.POSITIVE_INFINITY,
	});
	// Only a definite "signed out" prompts sign-in; an `error` access (e.g.
	// offline whoami) or no catalog at all falls through to the generic retry
	// state.
	const needsCatalogSignIn =
		catalog.isError &&
		catalogAccess.available &&
		!catalogAccess.resolving &&
		catalogAccess.access.status === "signed-out";
	const signInToCatalog = async (): Promise<void> => {
		const result = await catalogAccess.signIn();
		if (!result.ok && !result.cancelled) {
			toast.error(`Could not sign in to ${catalogAccess.title}`, { description: result.reason });
		}
	};
	// Sign-in, error and empty replace the whole catalog and center in the pane.
	const showsFullPaneState =
		!catalog.isPending &&
		!hardware.isPending &&
		(needsCatalogSignIn || catalog.isError || catalog.data.models.length === 0);
	const filteredModels = filterCatalogModels(catalog.data?.models ?? [], deferredSearch);

	return (
		<div
			className={cn("@container min-w-0", showsFullPaneState && "flex flex-1 flex-col")}
			data-qa-id="local-model-catalog"
		>
			{catalog.isPending || hardware.isPending ? (
				<ModelCatalogLoading />
			) : needsCatalogSignIn ? (
				<ModelCatalogSignIn
					title={catalogAccess.title ?? ""}
					signingIn={catalogAccess.signingIn}
					onSignIn={() => void signInToCatalog()}
					onCancel={() => void catalogAccess.cancelSignIn()}
				/>
			) : catalog.isError ? (
				<ModelCatalogError message={catalog.error.message} onRetry={() => void catalog.refetch()} />
			) : catalog.data.models.length === 0 ? (
				<ModelCatalogEmpty title={catalogAccess.title} />
			) : (
				<>
					{hardware.data ? (
						<ModelRecommendations
							models={catalog.data.models}
							hardware={hardware.data}
							onOpenModel={(model) => {
								// The row it jumps to must be in the table.
								setSearch("");
								if (model.id === selectedModelId) scrollToModelRow(model.id);
								else onSelectModel(model);
							}}
						/>
					) : null}
					<ModelCatalogTable
						models={filteredModels}
						hardware={hardware.data}
						search={search}
						onSearchChange={setSearch}
						onSelectModel={onSelectModel}
						selectedModelId={selectedModelId}
						renderDetail={renderDetail}
					/>
				</>
			)}
		</div>
	);
}

function filterCatalogModels(models: ModelCatalogEntry[], search: string): ModelCatalogEntry[] {
	const terms = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
	if (terms.length === 0) return models;

	return models.filter((model) => {
		const searchableText = [
			model.name,
			model.publisher,
			getPublisherDisplayName(model.publisher),
			model.description,
			model.modelType,
			model.libraryName,
			model.license,
			...model.tags,
			...model.quantizations.map((quantization) => quantization.method),
		]
			.join(" ")
			.toLowerCase();

		return terms.every((term) => searchableText.includes(term));
	});
}

function ModelCatalogSearch({
	value,
	onChange,
}: {
	value: string;
	onChange: (value: string) => void;
}) {
	return (
		<InputGroup size="sm" className="min-w-0 flex-1">
			<InputGroupInput
				type="search"
				aria-label="Search model catalog"
				placeholder="Search models"
				value={value}
				data-qa-id="model-catalog-search"
				onChange={(event) => onChange(event.currentTarget.value)}
			/>
			<InputGroupAddon>
				<SearchIcon aria-hidden="true" />
			</InputGroupAddon>
		</InputGroup>
	);
}

function ModelCatalogTable({
	models,
	hardware,
	search,
	onSearchChange,
	onSelectModel,
	selectedModelId,
	renderDetail,
}: {
	models: ModelCatalogEntry[];
	hardware: LocalInferenceHardwareProfile | undefined;
	search: string;
	onSearchChange: (value: string) => void;
	onSelectModel: (model: ModelCatalogEntry | undefined) => void;
	selectedModelId?: string | undefined;
	renderDetail?: ((model: ModelCatalogEntry) => ReactNode) | undefined;
}) {
	const [sort, setSort] = useState<CatalogSort>(defaultCatalogSort);
	const rows = sortCatalogModels(models, hardware, sort);
	const activeSortOption =
		catalogSortOptions.find((option) => option.value === sort) ?? catalogSortOptions[0];

	return (
		<div className="flex min-w-0 flex-col gap-4">
			<div className="flex items-center gap-2">
				<ModelCatalogSearch value={search} onChange={onSearchChange} />
				<DropdownMenu>
					<DropdownMenuTrigger
						render={
							<Button
								type="button"
								variant={sort === defaultCatalogSort ? "outline" : "secondary"}
								size="icon-sm"
								aria-label={`Sort models: ${activeSortOption.label}`}
								className="shrink-0"
								data-qa-id="model-catalog-sort"
							/>
						}
					>
						<ListFilterIcon aria-hidden="true" />
					</DropdownMenuTrigger>
					<DropdownMenuContent align="end">
						<DropdownMenuGroup>
							<DropdownMenuLabel>Sort by</DropdownMenuLabel>
							<DropdownMenuRadioGroup value={sort}>
								{catalogSortOptions.map((option) => (
									<DropdownMenuRadioItem
										key={option.value}
										value={option.value}
										closeOnClick
										onClick={() => setSort(option.value)}
									>
										{option.label}
									</DropdownMenuRadioItem>
								))}
							</DropdownMenuRadioGroup>
						</DropdownMenuGroup>
					</DropdownMenuContent>
				</DropdownMenu>
			</div>
			<ModelCatalogResults
				rows={rows}
				hardware={hardware}
				onClear={() => onSearchChange("")}
				onSelectModel={onSelectModel}
				selectedModelId={selectedModelId}
				renderDetail={renderDetail}
			/>
		</div>
	);
}

/**
 * The sorted result rows, split from the toolbar so `rows` reaches here as a
 * frozen prop and stays cached on `models`/`hardware`/`sort`, not on `search`.
 */
function ModelCatalogResults({
	rows,
	hardware,
	onClear,
	onSelectModel,
	selectedModelId,
	renderDetail,
}: {
	rows: readonly CatalogModelEvaluation[];
	hardware: LocalInferenceHardwareProfile | undefined;
	onClear: () => void;
	onSelectModel: (model: ModelCatalogEntry | undefined) => void;
	selectedModelId?: string | undefined;
	renderDetail?: ((model: ModelCatalogEntry) => ReactNode) | undefined;
}) {
	return rows.length === 0 ? (
		<ModelCatalogNoResults onClear={onClear} />
	) : (
		<ModelCatalogListFrame data-qa-id="model-catalog-table">
			{rows.map(({ model, compatibility }) => (
				<CatalogModelRow
					key={model.id}
					model={model}
					expanded={model.id === selectedModelId}
					onExpandedChange={(open) => onSelectModel(open ? model : undefined)}
					detail={renderDetail}
				>
					<span className="hidden @xl:flex">
						<ModelCapabilityIndicators
							capabilities={model.capabilities}
							modelId={model.id}
							modelType={model.modelType}
						/>
					</span>
					<ModelPerformance
						compatibility={compatibility}
						hasHardware={Boolean(hardware)}
						hasQuantizations={hasRecommendationQuantization(model)}
						fixedFitWidth
						wrap
					/>
				</CatalogModelRow>
			))}
		</ModelCatalogListFrame>
	);
}

function scrollToModelRow(modelId: string): void {
	const row = document.querySelector(`[data-qa-id="model-catalog-item-${CSS.escape(modelId)}"]`);
	if (row) scrollIntoNearestView(row, { margin: 16 });
}

/**
 * One catalog model as a collapsible row, like the Local Model Server's model
 * list: its summary, then its details beneath when expanded. Expanding it (a
 * click, a recommendation, a link) scrolls it to the top so the details are
 * in view.
 */
function CatalogModelRow({
	model,
	expanded,
	onExpandedChange,
	detail,
	children,
}: {
	model: ModelCatalogEntry;
	expanded: boolean;
	onExpandedChange: (open: boolean) => void;
	detail: ((model: ModelCatalogEntry) => ReactNode) | undefined;
	/** The row's facts beside the toggle (capabilities, performance). */
	children: ReactNode;
}) {
	const ref = useRef<HTMLLIElement>(null);
	useEffect(() => {
		if (expanded && ref.current) scrollIntoNearestView(ref.current, { margin: 16 });
	}, [expanded]);
	return (
		<li ref={ref} className="min-w-0" data-qa-id={`model-catalog-item-${model.id}`}>
			<Collapsible open={expanded && detail !== undefined} onOpenChange={onExpandedChange}>
				<SummaryCard.Row>
					<SummaryCard.Trigger
						type="button"
						aria-label={`View ${model.name} details`}
						data-qa-id={`model-catalog-select-${model.id}`}
					>
						<SummaryCard.Icon>
							<ModelPublisherIcon publisher={model.publisher} size="lg" />
						</SummaryCard.Icon>
						<SummaryCard.Content>
							<SummaryCard.Title>
								<span className="truncate">{model.name}</span>
							</SummaryCard.Title>
							<SummaryCard.Description data-qa-id="model-publisher">
								{getPublisherDisplayName(model.publisher)}
							</SummaryCard.Description>
						</SummaryCard.Content>
					</SummaryCard.Trigger>
					<SummaryCard.Actions className="gap-4">
						{children}
						<SummaryCard.Toggle label={`Toggle ${model.name} details`} open={expanded} />
					</SummaryCard.Actions>
				</SummaryCard.Row>
				{detail ? (
					<CollapsibleContent>
						<section
							aria-label="Model details"
							className="border-border bg-background/60 border-t p-4"
							data-qa-id="model-catalog-detail-section"
						>
							{expanded ? detail(model) : null}
						</section>
					</CollapsibleContent>
				) : null}
			</Collapsible>
		</li>
	);
}

function ModelCapabilityIndicators({
	capabilities,
	modelId,
	modelType,
}: {
	capabilities?: ModelCatalogCapabilities;
	modelId: string;
	modelType: string;
}) {
	const indicators = modelCapabilityIndicators.filter(({ id }) => capabilities?.[id]);

	if (indicators.length === 0) {
		return null;
	}

	const capabilityLabels = indicators.map(({ label }) => label).join(", ");

	return (
		<Tooltip>
			<TooltipTrigger
				render={
					<span
						className={cn(
							"bg-muted ring-foreground/5 inline-flex items-center rounded-full ring-1",
							indicators.length === 1 ? "size-5 justify-center" : "h-5 gap-2 px-1.5",
						)}
						aria-label={`Model type: ${modelType}. Capabilities: ${capabilityLabels}.`}
						data-qa-id={`model-catalog-capabilities-${modelId}`}
					/>
				}
			>
				{indicators.map(({ id, label, icon: Icon }) => (
					<span
						key={id}
						className="text-muted-foreground inline-flex size-3.5 items-center justify-center"
						aria-label={label}
						data-qa-id={`model-catalog-capability-${id}-${modelId}`}
					>
						<Icon className="size-3.5" aria-hidden="true" />
					</span>
				))}
			</TooltipTrigger>
			<TooltipContent className="flex-col items-start gap-1.5">
				<span className="font-medium" data-qa-id={`model-catalog-tooltip-model-type-${modelId}`}>
					{modelType}
				</span>
				<div className="flex flex-col gap-1">
					{indicators.map(({ id, label, icon: Icon }) => (
						<span
							key={id}
							className="inline-flex items-center gap-1.5"
							data-qa-id={`model-catalog-tooltip-capability-${id}-${modelId}`}
						>
							<Icon className="size-3.5" aria-hidden="true" />
							{label}
						</span>
					))}
				</div>
			</TooltipContent>
		</Tooltip>
	);
}
