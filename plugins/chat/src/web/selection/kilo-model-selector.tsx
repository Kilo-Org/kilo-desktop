"use client";

import { useVirtualizer } from "@tanstack/react-virtual";
import {
	ArrowRightIcon,
	BookOpenCheckIcon,
	CheckIcon,
	ChevronDownIcon,
	ChevronLeftIcon,
	ChevronRightIcon,
	CrosshairIcon,
	GaugeIcon,
	ListFilterIcon,
	PlusIcon,
	ServerIcon,
	SettingsIcon,
	SparklesIcon,
	StarIcon,
	XIcon,
	ZapIcon,
} from "lucide-react";
import {
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
	type FC,
	type KeyboardEvent,
	type MouseEvent,
	type MutableRefObject,
	type PointerEvent,
	type ReactNode,
	type RefObject,
} from "react";

import { KernelOs } from "@kilo-desktop/kernel";
import { useDomainObject } from "@kilo-desktop/kernel/web";
import { Navigation } from "@kilo-desktop/plugin-shell/contracts";
import { Badge } from "@kilo-desktop/ui/components/badge";
import { Button, buttonVariants } from "@kilo-desktop/ui/components/button";
import { CommandItem } from "@kilo-desktop/ui/components/command";
import {
	DropdownMenu,
	DropdownMenuCheckboxItem,
	DropdownMenuContent,
	DropdownMenuGroup,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuSub,
	DropdownMenuSubContent,
	DropdownMenuSubTrigger,
	DropdownMenuTrigger,
} from "@kilo-desktop/ui/components/dropdown-menu";
import {
	Empty,
	EmptyContent,
	EmptyDescription,
	EmptyHeader,
	EmptyMedia,
	EmptyTitle,
} from "@kilo-desktop/ui/components/empty";
import { ExternalLink } from "@kilo-desktop/ui/components/external-link";
import {
	createHoverCardHandle,
	HoverCard,
	HoverCardContent,
	HoverCardTrigger,
	type HoverCardActions,
	type HoverCardHandle,
} from "@kilo-desktop/ui/components/hover-card";
import { Popover, PopoverTrigger } from "@kilo-desktop/ui/components/popover";
import { ProviderIcon } from "@kilo-desktop/ui/components/provider-icon";
import { Skeleton } from "@kilo-desktop/ui/components/skeleton";
import { Tooltip, TooltipContent, TooltipTrigger } from "@kilo-desktop/ui/components/tooltip";
import { cn } from "@kilo-desktop/ui/lib/utils";

import type { ComposerActionPopoverProps } from "../../contracts";
import { useChatModelSelection } from "./ChatModelSelectionContext";
import {
	isKiloGatewayProvider,
	modelRefToId,
	parseModelId,
	type KiloCatalogModel,
	type KiloModelRef,
	type KiloProviderGroup,
} from "./model-catalog";
import type { ModelCostTier } from "./model-cost";
import { sortModelsWithFavoritesFirst } from "./model-favorites";
import {
	buildModelModeIndex,
	foldModeSiblings,
	knownModelMode,
	type ModelModeFamily,
	type ModelModeIcon,
	type ModelModeIndex,
} from "./model-modes";
import { filterModelsBySearchQuery } from "./model-search";
import { effortsForOptimisticTrigger } from "./model-selection-utils";
import {
	ModelSelector,
	ModelSelectorContent,
	ModelSelectorEmpty,
	ModelSelectorItem,
	ModelSelectorList,
	ModelSelectorRoot,
	ModelSelectorSearch,
	getModelEfforts,
	resolveModelEffort,
	useModelSelectorContext,
	type ModelSelectorEffortOption,
} from "./model-selector";
import { KILO_PROVIDER_ID, LOCAL_MODEL_SERVER_PROVIDER_ID } from "./provider-ids";
import { useKiloSignIn } from "./use-kilo-sign-in";
import { useModelFavorites } from "./use-model-favorites";

type RailSelection = "favorites" | (string & {});

const SIGN_IN_ITEM_ID = "kilo-sign-in";
const MODEL_ROW_ESTIMATE_PX = 32;
const MODEL_LIST_OVERSCAN = 12;
const KILO_MODEL_PAGE_BASE_URL = "https://kilo.ai/models/";
const MODEL_INFO_HOVER_OPEN_DELAY_MS = 250;
const MODEL_INFO_HOVER_CLOSE_DELAY_MS = 120;
const MODEL_SELECTOR_COLLISION_AVOIDANCE = {
	side: "flip",
	align: "shift",
	fallbackAxisSide: "none",
} as const;

/** cmdk scrolls the highlighted option into view; that fights wheel/trackpad scrolling. */
function suppressCmdkScrollIntoView(node: HTMLElement | null) {
	if (node) {
		node.scrollIntoView = () => {};
	}
}

type HorizontalScrollEdges = { left: boolean; right: boolean };

function readHorizontalEdges(viewport: HTMLElement): HorizontalScrollEdges {
	return {
		left: viewport.scrollLeft > 1,
		right: viewport.scrollLeft + viewport.clientWidth < viewport.scrollWidth - 1,
	};
}

/** Tracks horizontal overflow on the provider tab strip to show scroll arrows only when needed. */
function useHorizontalScrollEdges(viewportRef: RefObject<HTMLElement | null>) {
	const [edges, setEdges] = useState<HorizontalScrollEdges>({ left: false, right: false });

	const update = () => {
		const viewport = viewportRef.current;
		if (!viewport) return;
		const next = readHorizontalEdges(viewport);
		setEdges((current) =>
			current.left === next.left && current.right === next.right ? current : next,
		);
	};

	useEffect(() => {
		const viewport = viewportRef.current;
		if (!viewport) return;
		const sync = () => {
			const next = readHorizontalEdges(viewport);
			setEdges((current) =>
				current.left === next.left && current.right === next.right ? current : next,
			);
		};
		const observer = new ResizeObserver(sync);
		observer.observe(viewport);
		if (viewport.firstElementChild) observer.observe(viewport.firstElementChild);
		sync();
		return () => observer.disconnect();
	}, [viewportRef]);

	return { edges, update };
}

function toggledSet<T>(current: ReadonlySet<T>, value: T, checked: boolean): Set<T> {
	const next = new Set(current);
	if (checked) next.add(value);
	else next.delete(value);
	return next;
}

type ListNavigationKey = "ArrowDown" | "ArrowUp" | "Home" | "End";

function isListNavigationKey(key: string): key is ListNavigationKey {
	return key === "ArrowUp" || key === "ArrowDown" || key === "Home" || key === "End";
}

type CatalogModelSection = {
	id: "auto" | "recommended" | "kilo";
	label: "Auto models" | "Recommended" | "Kilo Gateway";
	models: readonly KiloCatalogModel[];
};

type CatalogListEntry =
	| { kind: "section"; id: string; label: string }
	| { kind: "model"; model: KiloCatalogModel };

function isKiloAutoModel(model: KiloCatalogModel): boolean {
	return (
		model.providerID === KILO_PROVIDER_ID &&
		(model.modelID.startsWith("kilo-auto/") ||
			model.modelID === "auto-small" ||
			model.name.startsWith("Auto ") ||
			model.name === "Organization Auto")
	);
}

function gatewayPublisherId(model: KiloCatalogModel): string | undefined {
	if (model.providerID !== KILO_PROVIDER_ID || isKiloAutoModel(model)) return undefined;
	// "~vendor/..." ids are floating "latest" aliases from the same publisher as "vendor/...".
	const modelID = model.modelID.replace(/^~/, "");
	const separator = modelID.indexOf("/");
	return separator > 0 ? modelID.slice(0, separator) : "other";
}

function gatewayPublisherLabel(model: KiloCatalogModel, id: string): string {
	if (id === "other") return "Other";
	const separator = model.name.indexOf(": ");
	if (separator > 0) return model.name.slice(0, separator);
	if (id === "openai") return "OpenAI";
	if (id === "xai") return "xAI";
	return id
		.split("-")
		.map((word) => word.charAt(0).toUpperCase() + word.slice(1))
		.join(" ");
}

function kiloGatewayModelSections(models: readonly KiloCatalogModel[]): CatalogModelSection[] {
	const auto: KiloCatalogModel[] = [];
	const recommended: KiloCatalogModel[] = [];
	const remaining: KiloCatalogModel[] = [];

	for (const model of models) {
		if (isKiloAutoModel(model)) {
			auto.push(model);
		} else if (model.recommendedIndex !== undefined) {
			recommended.push(model);
		} else {
			remaining.push(model);
		}
	}

	const byRecommendation = (left: KiloCatalogModel, right: KiloCatalogModel) =>
		(left.recommendedIndex ?? Number.POSITIVE_INFINITY) -
			(right.recommendedIndex ?? Number.POSITIVE_INFINITY) || left.name.localeCompare(right.name);
	auto.sort(byRecommendation);
	recommended.sort(byRecommendation);
	remaining.sort((left, right) => left.name.localeCompare(right.name));

	return [
		...(auto.length > 0 ? [{ id: "auto", label: "Auto models", models: auto } as const] : []),
		...(recommended.length > 0
			? [{ id: "recommended", label: "Recommended", models: recommended } as const]
			: []),
		...(remaining.length > 0
			? [{ id: "kilo", label: "Kilo Gateway", models: remaining } as const]
			: []),
	];
}

function showsCostIndicator(
	model: KiloCatalogModel,
): model is KiloCatalogModel & { costTier: ModelCostTier } {
	return model.providerID === KILO_PROVIDER_ID && !!model.costTier && !isKiloAutoModel(model);
}

const COST_INDICATORS = {
	low: { tooltip: "Cost: Low", dollars: "$" },
	medium: { tooltip: "Cost: Medium", dollars: "$$" },
	high: { tooltip: "Cost: High", dollars: "$$$" },
	"very-high": { tooltip: "Cost: Very High", dollars: "$$$+" },
} as const satisfies Record<ModelCostTier, { tooltip: string; dollars: string }>;

type GatewayCostFilter = ModelCostTier | "free" | "auto";
const GATEWAY_COST_OPTIONS: readonly { id: GatewayCostFilter; label: string }[] = [
	{ id: "free", label: "Free" },
	{ id: "low", label: "Low" },
	{ id: "medium", label: "Medium" },
	{ id: "high", label: "High" },
	{ id: "very-high", label: "Very high" },
	{ id: "auto", label: "Auto" },
];

const EFFORT_HINTS: Record<string, string> = {
	none: "No extended thinking",
	minimal: "Minimal thinking",
	low: "Fast · minimal thinking",
	medium: "Balanced speed & depth",
	high: "Deeper multi-step reasoning",
	xhigh: "Extra-deep reasoning",
	max: "Maximum reasoning budget",
};

function effortBarsLevel(effortId: string, efforts: readonly ModelSelectorEffortOption[]): number {
	switch (effortId) {
		case "none":
			return 0;
		case "minimal":
		case "low":
			return 1;
		case "medium":
			return 2;
		case "high":
			return 3;
		case "xhigh":
		case "max":
			return 4;
		default: {
			const index = efforts.findIndex((entry) => entry.id === effortId);
			if (index < 0 || efforts.length <= 1) return 2;
			return Math.max(1, Math.min(4, Math.round(((index + 1) / efforts.length) * 4)));
		}
	}
}

function effortHint(effortId: string | undefined): string {
	if (!effortId) return "Not configurable";
	return EFFORT_HINTS[effortId] ?? knownModelMode(effortId)?.hint ?? "Custom reasoning effort";
}

const ModeGlyph: FC<{ icon: ModelModeIcon; className?: string }> = ({ icon, className }) => {
	const classes = cn("size-3 shrink-0", className);
	switch (icon) {
		case "zap":
			return <ZapIcon className={classes} aria-hidden="true" />;
		case "sparkles":
			return <SparklesIcon className={classes} aria-hidden="true" />;
		case "target":
			return <CrosshairIcon className={classes} aria-hidden="true" />;
		case "gauge":
			return <GaugeIcon className={classes} aria-hidden="true" />;
		default: {
			const _exhaustive: never = icon;
			return _exhaustive;
		}
	}
};

function compactProviderLabel(provider: KiloProviderGroup, sourceProviderId?: string): string {
	if (isKiloGatewayProvider(provider)) return "Kilo";
	if (provider.id === sourceProviderId || provider.id === LOCAL_MODEL_SERVER_PROVIDER_ID) {
		return "Local";
	}
	return provider.name;
}

const EffortSignalBars: FC<{ level: number; className?: string }> = ({ level, className }) => {
	const heights = ["h-1", "h-1.5", "h-2", "h-2.5"] as const;
	return (
		<span className={cn("inline-flex h-2.5 shrink-0 items-end gap-[1.5px]", className)} aria-hidden>
			{heights.map((height, index) => (
				<span
					key={height}
					className={cn(
						"w-[2px] rounded-[1px] bg-current transition-opacity",
						height,
						index < level ? "opacity-95" : "opacity-25",
					)}
				/>
			))}
		</span>
	);
};

function withProviderIcon(model: KiloCatalogModel): KiloCatalogModel {
	return {
		...model,
		icon: (
			<ProviderIcon
				provider={model.providerID}
				variant="color"
				size={14}
				fallbackLabel={model.providerName ?? model.providerID}
			/>
		),
	};
}

/** Trigger-only row from localStorage while `provider.list` is still in flight. */
function optimisticTriggerModel(
	ref: KiloModelRef,
	meta: {
		name: string | undefined;
		effort: string | undefined;
		efforts: readonly ModelSelectorEffortOption[] | undefined;
	},
): KiloCatalogModel {
	const efforts = effortsForOptimisticTrigger(meta.effort, meta.efforts);
	return {
		id: modelRefToId(ref),
		name: meta.name ?? ref.modelID,
		providerID: ref.providerID,
		modelID: ref.modelID,
		...(efforts ? { efforts } : {}),
	};
}

const NO_PROVIDERS: readonly KiloProviderGroup[] = [];
const NO_MODELS: readonly KiloCatalogModel[] = [];

/** The catalog's providers, with the local model source's slotted in before the first non-Kilo one. */
function withSourceProvider(
	catalogProviders: readonly KiloProviderGroup[],
	sourceProviderId: string | undefined,
	sourceTitle: string | undefined,
): readonly KiloProviderGroup[] {
	if (
		!sourceProviderId ||
		!sourceTitle ||
		catalogProviders.some((provider) => provider.id === sourceProviderId)
	) {
		return catalogProviders;
	}
	const localProvider: KiloProviderGroup = {
		id: sourceProviderId,
		name: sourceTitle,
		connected: false,
	};
	const firstNonKilo = catalogProviders.findIndex((provider) => !isKiloGatewayProvider(provider));
	if (firstNonKilo < 0) return [...catalogProviders, localProvider];
	return [
		...catalogProviders.slice(0, firstNonKilo),
		localProvider,
		...catalogProviders.slice(firstNonKilo),
	];
}

/** The rail shown: the person's pick while it exists, else favorites, the model's provider, or the first. */
function resolveActiveRail(
	providers: readonly KiloProviderGroup[],
	railSelection: RailSelection | undefined,
	hasFavorites: boolean,
	model: KiloModelRef | undefined,
): RailSelection | undefined {
	if (railSelection === "favorites") {
		return "favorites";
	}
	if (railSelection && providers.some((provider) => provider.id === railSelection)) {
		return railSelection;
	}
	if (hasFavorites) {
		return "favorites";
	}
	if (model && providers.some((provider) => provider.id === model.providerID)) {
		return model.providerID;
	}
	return providers[0]?.id;
}

function gatewayPublisherOptions(
	models: readonly KiloCatalogModel[],
): readonly { id: string; label: string }[] {
	const options = new Map<string, string>();
	for (const entry of models) {
		const id = gatewayPublisherId(entry);
		if (id && !options.has(id)) options.set(id, gatewayPublisherLabel(entry, id));
	}
	return [...options]
		.map(([id, label]) => ({ id, label }))
		.sort((a, b) => a.label.localeCompare(b.label));
}

/** The selected publishers the catalog still has. */
function selectedPublisherIds(
	publishers: readonly { id: string }[],
	selected: ReadonlySet<string>,
): ReadonlySet<string> {
	return new Set(publishers.map(({ id }) => id).filter((id) => selected.has(id)));
}

function filterVisibleModels(
	models: readonly KiloCatalogModel[],
	view: {
		readonly activeRail: RailSelection | undefined;
		readonly activePublishers: ReadonlySet<string>;
		readonly favoriteIds: ReadonlySet<string>;
		readonly hasGatewayFilters: boolean;
		readonly kiloRailSelected: boolean;
		readonly searchQuery: string;
		readonly selectedCosts: ReadonlySet<GatewayCostFilter>;
	},
): readonly KiloCatalogModel[] {
	const { activeRail, activePublishers, favoriteIds, selectedCosts } = view;
	if (view.searchQuery.trim().length > 0)
		return filterModelsBySearchQuery(models, view.searchQuery);
	const scoped =
		activeRail === "favorites"
			? models.filter((entry) => favoriteIds.has(entry.id))
			: !activeRail
				? sortModelsWithFavoritesFirst(models, favoriteIds)
				: sortModelsWithFavoritesFirst(
						models.filter((entry) => entry.providerID === activeRail),
						favoriteIds,
					);
	if (!view.kiloRailSelected || !view.hasGatewayFilters) return scoped;
	return scoped.filter((entry) => {
		const matchesCost =
			selectedCosts.size === 0 ||
			(selectedCosts.has("free") && isFreeCatalogModel(entry)) ||
			(isKiloAutoModel(entry)
				? selectedCosts.has("auto")
				: entry.costTier !== undefined && selectedCosts.has(entry.costTier));
		const publisher = gatewayPublisherId(entry);
		return (
			matchesCost &&
			(activePublishers.size === 0 || (publisher !== undefined && activePublishers.has(publisher)))
		);
	});
}

function selectorModels(
	models: readonly KiloCatalogModel[],
	selectedId: string | undefined,
	trigger: {
		readonly pendingModel: KiloModelRef | undefined;
		readonly name: string | undefined;
		readonly effort: string | undefined;
		readonly efforts: readonly ModelSelectorEffortOption[] | undefined;
	},
): readonly KiloCatalogModel[] {
	const { pendingModel, ...meta } = trigger;
	if (models.length === 0 && pendingModel) {
		return [withProviderIcon(optimisticTriggerModel(pendingModel, meta))];
	}
	if (!selectedId) {
		return models;
	}
	const selectedIndex = models.findIndex((entry) => entry.id === selectedId);
	if (selectedIndex < 0) {
		return models;
	}
	const next = models.slice();
	next[selectedIndex] = withProviderIcon(models[selectedIndex]!);
	return next;
}

function shouldMoveListWithHomeEnd(target: EventTarget | null, key: "Home" | "End"): boolean {
	if (!(target instanceof HTMLInputElement) && !(target instanceof HTMLTextAreaElement)) {
		return true;
	}
	const caretStart = target.selectionStart ?? 0;
	const caretEnd = target.selectionEnd ?? 0;
	if (key === "Home") {
		return caretStart === 0 && caretEnd === 0;
	}
	return caretStart === target.value.length && caretEnd === target.value.length;
}

function nextHighlightIndex(length: number, currentIndex: number, key: ListNavigationKey): number {
	if (length <= 0) {
		return -1;
	}
	switch (key) {
		case "Home":
			return 0;
		case "End":
			return length - 1;
		case "ArrowDown":
			if (currentIndex < 0) {
				return 0;
			}
			return Math.min(currentIndex + 1, length - 1);
		case "ArrowUp":
			if (currentIndex < 0) {
				return 0;
			}
			return Math.max(currentIndex - 1, 0);
		default: {
			const _exhaustive: never = key;
			return _exhaustive;
		}
	}
}

/**
 * Unified inference capsule: combines Provider, Model, Mode (`Fast`, `UltraCode`,
 * etc.), and Reasoning Effort with inline 1-click Effort cycling and a
 * single-column tuning popover.
 */
export const KiloModelSelectorView: FC = () => {
	const [open, setOpen] = useState(false);
	const {
		model,
		name,
		effort,
		efforts,
		setEffort,
		catalog,
		isCatalogPending,
		isSelectionPending = false,
		isCatalogError,
		modelSource,
	} = useChatModelSelection();

	const models = catalog?.models ?? NO_MODELS;
	const modeIndex = buildModelModeIndex(models);
	const selectedId = model ? modelRefToId(model) : undefined;
	const matchedModel = selectedId
		? models.find((candidate) => candidate.id === selectedId)
		: undefined;
	// Pending, or a kept Kilo model that Kilo doesn't list while the sign-in is expired.
	const activeModel =
		matchedModel ??
		(model && (isCatalogPending || catalog?.kiloSignInExpired)
			? optimisticTriggerModel(model, { name, effort, efforts })
			: undefined);
	const activeMode = activeModel ? modeIndex.modeByModelId.get(activeModel.id) : undefined;
	const activeModeFamily = activeModel ? modeIndex.familyByModelId.get(activeModel.id) : undefined;
	const displayModelName =
		activeMode && activeModeFamily ? activeModeFamily.baseModel.name : activeModel?.name;
	const activeEfforts = getModelEfforts(activeModel);
	const resolvedEffortId = resolveModelEffort(
		activeModel ? [activeModel] : NO_MODELS,
		activeModel?.id,
		effort,
	);
	const activeEffortOption = resolvedEffortId
		? activeEfforts?.find((entry) => entry.id === resolvedEffortId)
		: undefined;
	const activeEffortMode = activeEffortOption ? knownModelMode(activeEffortOption.id) : undefined;
	const hasProviders = (catalog?.providers.length ?? 0) > 0 || modelSource !== undefined;
	const showLoadingPlaceholder = (isCatalogPending || isSelectionPending) && !model;
	const isTriggerDisabled =
		isCatalogError || (!isCatalogPending && models.length === 0 && !hasProviders);

	const cycleEffort = () => {
		if (!activeEfforts?.length) {
			if (!isTriggerDisabled) setOpen((current) => !current);
			return;
		}
		const currentIndex = activeEffortOption
			? activeEfforts.findIndex((entry) => entry.id === activeEffortOption.id)
			: -1;
		const next = activeEfforts[(currentIndex + 1) % activeEfforts.length];
		if (next) setEffort(next.id);
	};

	return (
		<Popover open={open} onOpenChange={setOpen}>
			<div
				data-qa-id="kilo-model-selector-capsule"
				className="bg-foreground/6 flex h-7 min-w-0 items-center overflow-hidden rounded-[9px] p-0.5"
			>
				<PopoverTrigger
					type="button"
					disabled={isTriggerDisabled}
					aria-label={showLoadingPlaceholder ? "Loading models" : "Select model"}
					aria-busy={isCatalogPending || undefined}
					data-qa-id="kilo-model-selector-trigger"
					className={cn(
						"hover:bg-foreground/7 aria-expanded:bg-foreground/7 focus-visible:ring-ring/50 flex h-6 min-w-0 cursor-pointer items-center gap-1.5 rounded-[7px] px-2 text-xs whitespace-nowrap transition-colors outline-none focus-visible:ring-2 disabled:cursor-not-allowed disabled:opacity-50",
						open && "bg-foreground/7",
					)}
					onKeyDown={(event) => {
						if (event.key === "ArrowDown" || event.key === "ArrowUp") {
							event.preventDefault();
							setOpen(true);
						}
					}}
				>
					{showLoadingPlaceholder ? (
						<span
							data-slot="model-selector-value"
							data-model-selected="false"
							className="flex min-w-0 items-center gap-1.5"
						>
							<span className="flex min-w-0 items-center gap-1.5" aria-hidden>
								<Skeleton className="size-3.5 shrink-0 rounded-sm" />
								<Skeleton className="h-3 w-24" />
							</span>
							<span className="sr-only">Loading models…</span>
						</span>
					) : activeModel ? (
						<span
							data-slot="model-selector-value"
							data-model-selected="true"
							className="flex min-w-0 items-center gap-1.5"
						>
							<span className="flex size-3.5 shrink-0 items-center justify-center">
								<ProviderIcon
									provider={activeModel.providerID}
									variant="color"
									size={14}
									fallbackLabel={activeModel.providerName ?? activeModel.providerID}
								/>
							</span>
							<span
								data-slot="model-selector-name"
								title={activeModel.name}
								className="min-w-0 truncate font-medium"
							>
								{displayModelName}
							</span>
							{activeMode ? (
								<span
									data-qa-id="kilo-model-selector-active-mode"
									className="bg-background/70 text-foreground/85 inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] leading-none font-medium"
								>
									<ModeGlyph icon={activeMode.icon} className="size-2.5" />
									<span>{activeMode.label}</span>
								</span>
							) : null}
						</span>
					) : (
						<span
							data-slot="model-selector-value"
							data-model-selected="false"
							className="text-muted-foreground"
						>
							Select model
						</span>
					)}
					<ChevronDownIcon className="size-3.5 shrink-0 opacity-50" aria-hidden="true" />
				</PopoverTrigger>

				{!showLoadingPlaceholder && activeModel ? (
					<>
						<span
							aria-hidden="true"
							data-slot="model-selector-effort"
							className="bg-foreground/15 mx-0.5 h-3.5 w-px shrink-0"
						/>
						<button
							type="button"
							data-slot="model-selector-effort"
							data-qa-id="kilo-model-selector-effort-trigger"
							aria-label={
								activeEffortOption
									? `Reasoning effort: ${activeEffortOption.name}`
									: "Fixed reasoning"
							}
							title={activeEffortOption ? "Click to cycle reasoning effort" : "Open model settings"}
							className={cn(
								"hover:bg-foreground/7 focus-visible:ring-ring/50 flex h-6 shrink-0 cursor-pointer items-center gap-1.5 rounded-[7px] px-2 text-xs whitespace-nowrap transition-colors outline-none focus-visible:ring-2",
								activeEffortOption
									? "text-muted-foreground hover:text-foreground"
									: "text-muted-foreground/60 hover:text-muted-foreground",
							)}
							onClick={cycleEffort}
						>
							{activeEffortOption && activeEfforts ? (
								<>
									{activeEffortMode ? (
										<ModeGlyph icon={activeEffortMode.icon} />
									) : (
										<EffortSignalBars
											level={effortBarsLevel(activeEffortOption.id, activeEfforts)}
										/>
									)}
									<span>{activeEffortOption.name}</span>
								</>
							) : (
								<span>Fixed</span>
							)}
						</button>
					</>
				) : null}
			</div>
			<KiloModelSelectorContent open={open} close={() => setOpen(false)} />
		</Popover>
	);
};

/**
 * What the picker lists for the person's rail, search and gateway filters:
 * the providers strip, the models (in sections on Kilo's rail), the local
 * model source's states, and the catalog the selector root reads.
 */
function useCatalogView(
	selection: ReturnType<typeof useChatModelSelection>,
	view: {
		readonly railSelection: RailSelection | undefined;
		readonly searchQuery: string;
		readonly selectedCosts: ReadonlySet<GatewayCostFilter>;
		readonly selectedPublishers: ReadonlySet<string>;
		readonly isStartingLocalProvider: boolean;
		readonly localServerStarting: boolean;
		readonly needsSignIn: boolean;
	},
) {
	const { favoriteIds, toggleFavorite, hasFavorites } = useModelFavorites();
	const {
		model,
		name,
		effort,
		efforts,
		catalog,
		isCatalogPending,
		isCatalogFetching = false,
		modelSource,
	} = selection;
	const { searchQuery, selectedCosts } = view;
	const sourceProviderId = modelSource?.providerId;
	const providers = withSourceProvider(
		catalog?.providers ?? NO_PROVIDERS,
		sourceProviderId,
		modelSource?.title,
	);
	const activeRail = resolveActiveRail(providers, view.railSelection, hasFavorites, model);
	const kiloRailSelected = providers.some(
		(provider) => provider.id === activeRail && isKiloGatewayProvider(provider),
	);
	const models = catalog?.models ?? NO_MODELS;
	const modeIndex = buildModelModeIndex(models);
	const isSearching = searchQuery.trim().length > 0;
	const gatewayPublishers = gatewayPublisherOptions(models);
	const activePublishers = selectedPublisherIds(gatewayPublishers, view.selectedPublishers);
	const hasGatewayFilters = selectedCosts.size > 0 || activePublishers.size > 0;
	const visibleModels = foldModeSiblings(
		filterVisibleModels(models, {
			activeRail,
			activePublishers,
			favoriteIds,
			hasGatewayFilters,
			kiloRailSelected,
			searchQuery,
			selectedCosts,
		}),
		modeIndex,
	);
	const modelSections =
		kiloRailSelected && !isSearching && !hasGatewayFilters
			? kiloGatewayModelSections(visibleModels)
			: undefined;
	const displayedModels = modelSections?.flatMap((section) => section.models) ?? visibleModels;
	const showSignInItem = view.needsSignIn && !isCatalogPending && !isSearching && kiloRailSelected;
	const sourceRailSelected = sourceProviderId !== undefined && activeRail === sourceProviderId;
	const catalogHasLocalModels = models.some((entry) => entry.providerID === sourceProviderId);
	const awaitingLocalCatalog =
		sourceRailSelected &&
		!catalogHasLocalModels &&
		(modelSource?.pending === true || (modelSource?.hasModels === true && isCatalogFetching));
	const showLocalModelLoading =
		(!catalogHasLocalModels &&
			(view.isStartingLocalProvider || (sourceRailSelected && view.localServerStarting))) ||
		awaitingLocalCatalog;
	const selectedId = model ? modelRefToId(model) : undefined;
	const activeModeFamily = selectedId ? modeIndex.familyByModelId.get(selectedId) : undefined;
	const currentListModelId = activeModeFamily?.baseModel.id ?? selectedId;
	return {
		favoriteIds,
		toggleFavorite,
		providers,
		activeRail,
		kiloRailSelected,
		isSearching,
		gatewayPublishers,
		activePublishers,
		hasGatewayFilters,
		modelSections,
		displayedModels,
		modeIndex,
		activeModeFamily,
		currentListModelId,
		showModelProviderIcons: isSearching || activeRail === "favorites" || activeRail === undefined,
		showSignInItem,
		showLocalModelLoading,
		showLocalModelEmptyState:
			!isCatalogPending &&
			!showLocalModelLoading &&
			!isSearching &&
			sourceRailSelected &&
			!catalogHasLocalModels,
		showLocalModelActions:
			!isCatalogPending && !showLocalModelLoading && !isSearching && sourceRailSelected,
		navIds: showSignInItem
			? [SIGN_IN_ITEM_ID, ...displayedModels.map((entry) => entry.id)]
			: displayedModels.map((entry) => entry.id),
		selectedId,
		modelsForSelector: selectorModels(models, selectedId, {
			pendingModel: isCatalogPending ? model : undefined,
			name,
			effort,
			efforts,
		}),
		showProviderStrip: isCatalogPending || providers.length > 0,
	};
}

export const KiloModelSelectorContent: FC<Pick<ComposerActionPopoverProps, "open" | "close">> = ({
	open,
	close,
}) => {
	const navigation = useDomainObject(Navigation);
	const { needsSignIn, signIn } = useKiloSignIn();
	const selection = useChatModelSelection();
	const { setModel, effort, setEffort, refreshCatalog, modelSource } = selection;
	const isCatalogPending = selection.isCatalogPending;
	useEffect(() => {
		if (open) refreshCatalog?.();
	}, [open, refreshCatalog]);

	const sourceProviderId = modelSource?.providerId;
	const sourceStatus = modelSource?.status;
	const startSource = modelSource?.start;
	const [railSelection, setRailSelection] = useState<RailSelection | undefined>(undefined);
	const [isStartingLocalProvider, setIsStartingLocalProvider] = useState(false);
	const isStartingLocalProviderRef = useRef(false);
	const [searchQuery, setSearchQuery] = useState("");
	const [selectedCosts, setSelectedCosts] = useState<ReadonlySet<GatewayCostFilter>>(
		() => new Set(),
	);
	const [selectedPublishers, setSelectedPublishers] = useState<ReadonlySet<string>>(
		() => new Set(),
	);
	const [highlightId, setHighlightId] = useState<string | undefined>(undefined);
	const scrollToHighlightedRef = useRef<(id: string) => void>(() => {});
	const isListScrollingRef = useRef(false);
	const [wasOpen, setWasOpen] = useState(open);
	if (open !== wasOpen) {
		setWasOpen(open);
		if (!open) {
			setSearchQuery("");
			setHighlightId(undefined);
		}
	}

	const localServerRunning =
		sourceStatus?.status === "ready" || sourceStatus?.status === "loading-model";
	const localServerStarting =
		sourceStatus?.status === "preparing-runtime" || sourceStatus?.status === "starting";
	const {
		favoriteIds,
		toggleFavorite,
		providers,
		activeRail,
		kiloRailSelected,
		isSearching,
		gatewayPublishers,
		activePublishers,
		hasGatewayFilters,
		modelSections,
		displayedModels,
		modeIndex,
		activeModeFamily,
		currentListModelId,
		showModelProviderIcons,
		showSignInItem,
		showLocalModelLoading,
		showLocalModelEmptyState,
		showLocalModelActions,
		navIds,
		selectedId,
		modelsForSelector,
		showProviderStrip,
	} = useCatalogView(selection, {
		railSelection,
		searchQuery,
		selectedCosts,
		selectedPublishers,
		isStartingLocalProvider,
		localServerStarting,
		needsSignIn,
	});

	const selectRail = (nextRail: RailSelection) => {
		setRailSelection(nextRail);
		setSearchQuery("");
		setHighlightId(undefined);
		if (
			nextRail !== sourceProviderId ||
			localServerRunning ||
			localServerStarting ||
			!startSource ||
			isStartingLocalProviderRef.current
		) {
			return;
		}
		isStartingLocalProviderRef.current = true;
		setIsStartingLocalProvider(true);
		void startSource()
			.catch(() => undefined)
			.finally(() => {
				isStartingLocalProviderRef.current = false;
				setIsStartingLocalProvider(false);
			});
	};

	const clearGatewayFilters = () => {
		setSelectedCosts(new Set());
		setSelectedPublishers(new Set());
		setHighlightId(undefined);
	};

	const sourceSettingsSection = modelSource?.settingsSection;
	const openLocalModelServerSettings = () =>
		void navigation?.methods
			.openSettings({ ...(sourceSettingsSection ? { section: sourceSettingsSection } : {}) })
			.catch(() => undefined);

	const commandValue =
		highlightId && navIds.includes(highlightId)
			? highlightId
			: (displayedModels.find((entry) => entry.id === currentListModelId)?.id ?? navIds[0]);

	return (
		<ModelSelectorRoot
			embedded
			open={open}
			onOpenChange={(next) => {
				if (!next) close();
			}}
			models={modelsForSelector}
			{...(selectedId === undefined ? {} : { value: selectedId })}
			{...(effort === undefined ? {} : { effort })}
			onValueChange={(next) => {
				const parsed = parseModelId(next);
				if (parsed) {
					setModel(parsed);
					setRailSelection(parsed.providerID);
					setHighlightId(next);
				}
			}}
			onEffortChange={setEffort}
		>
			<ModelSelectorContent
				searchable
				shouldFilter={false}
				align="start"
				side="bottom"
				collisionAvoidance={MODEL_SELECTOR_COLLISION_AVOIDANCE}
				className="ring-foreground/15 w-[min(100vw,25rem)] max-w-[min(100vw,25rem)] min-w-0 p-0"
				data-qa-id="kilo-model-selector-content"
				{...(commandValue !== undefined ? { commandValue } : {})}
				onCommandValueChange={(next) => {
					if (isListScrollingRef.current) return;
					setHighlightId(next);
				}}
				onCommandKeyDown={(event) => {
					if (!isListNavigationKey(event.key)) return;
					if (
						(event.key === "Home" || event.key === "End") &&
						!shouldMoveListWithHomeEnd(event.target, event.key)
					) {
						return;
					}
					if (navIds.length === 0) return;
					event.preventDefault();
					const currentIndex = commandValue ? navIds.indexOf(commandValue) : -1;
					const nextIndex = nextHighlightIndex(navIds.length, currentIndex, event.key);
					const next = navIds[nextIndex];
					if (!next) return;
					setHighlightId(next);
					scrollToHighlightedRef.current(next);
				}}
			>
				<div
					className="flex max-h-[calc(100dvh-2rem)] w-full min-w-0 flex-col overflow-hidden"
					{...(isCatalogPending || showLocalModelLoading
						? {
								"data-qa-id": "kilo-model-selector-loading",
								"aria-busy": true as const,
								"aria-label": "Loading models",
							}
						: {})}
				>
					{/* Band 1: Search bar */}
					<div className="border-b py-2 pr-1.5 pl-3">
						<div className="flex h-5 items-center gap-1 [&_[data-slot=command-input-wrapper]]:m-0 [&_[data-slot=command-input-wrapper]]:h-5 [&_[data-slot=command-input-wrapper]]:min-w-0 [&_[data-slot=command-input-wrapper]]:flex-1 [&_[data-slot=command-input-wrapper]]:gap-2 [&_[data-slot=command-input-wrapper]]:border-0 [&_[data-slot=command-input-wrapper]]:px-0 [&_[data-slot=command-input-wrapper]]:py-0">
							<ModelSelectorSearch
								placeholder="Search models"
								value={searchQuery}
								onValueChange={(next) => {
									setSearchQuery(next);
									setHighlightId(undefined);
								}}
								disabled={isCatalogPending || showLocalModelLoading}
								className="h-5 text-sm leading-none"
							/>
							{searchQuery.length > 0 ? (
								<Button
									type="button"
									variant="ghost"
									size="icon-xs"
									aria-label="Clear search"
									onClick={() => {
										setSearchQuery("");
										setHighlightId(undefined);
									}}
									onKeyDown={(event: KeyboardEvent<HTMLButtonElement>) => event.stopPropagation()}
								>
									<XIcon className="size-3.5" aria-hidden="true" />
								</Button>
							) : null}
							{showLocalModelActions ? (
								<LocalModelServerSettingsButton onClick={openLocalModelServerSettings} />
							) : null}
							{!isCatalogPending && !isSearching && kiloRailSelected ? (
								<GatewayModelFilter
									selectedCosts={selectedCosts}
									publishers={gatewayPublishers}
									selectedPublishers={activePublishers}
									onCostCheckedChange={(cost, checked) => {
										setSelectedCosts((current) => toggledSet(current, cost, checked));
										setHighlightId(undefined);
									}}
									onPublisherCheckedChange={(publisher, checked) => {
										setSelectedPublishers((current) => toggledSet(current, publisher, checked));
										setHighlightId(undefined);
									}}
									onClear={clearGatewayFilters}
								/>
							) : null}
						</div>
					</div>

					{/* Band 2: Horizontal Provider Strip */}
					{isCatalogPending ? (
						<ProviderStripSkeleton />
					) : showProviderStrip ? (
						<ProviderStrip
							providers={providers}
							selectedRail={isSearching ? undefined : activeRail}
							onSelectRail={selectRail}
							sourceProviderId={sourceProviderId}
						/>
					) : null}

					{/* Band 3: Virtualized Grouped Model List */}
					<div className="flex h-56 min-h-0 flex-col overflow-hidden">
						{isCatalogPending || showLocalModelLoading ? (
							<>
								<span className="sr-only">Loading models…</span>
								<ModelListSkeleton />
							</>
						) : (
							<VirtualizedCatalogList
								models={displayedModels}
								currentModelId={currentListModelId}
								modeIndex={modeIndex}
								{...(modelSections ? { sections: modelSections } : {})}
								favoriteIds={favoriteIds}
								showProviderIcons={showModelProviderIcons}
								showSignInItem={showSignInItem}
								onSignIn={signIn}
								emptyContent={
									showLocalModelEmptyState ? (
										<LocalModelServerEmptyState onAddModel={openLocalModelServerSettings} />
									) : activeRail === "favorites" && !isSearching ? (
										"No favorite models yet."
									) : kiloRailSelected && !isSearching && hasGatewayFilters ? (
										<div className="flex flex-col items-center gap-2">
											<span>No models match these filters.</span>
											<Button
												type="button"
												variant="ghost"
												size="xs"
												data-qa-id="kilo-model-filter-clear-empty"
												onClick={clearGatewayFilters}
											>
												Clear filters
											</Button>
										</div>
									) : (
										"No models found."
									)
								}
								scrollToHighlightedRef={scrollToHighlightedRef}
								isListScrollingRef={isListScrollingRef}
								onCommitModel={close}
								onToggleFavorite={(entry) => {
									toggleFavorite({
										providerID: entry.providerID,
										modelID: entry.modelID,
									});
								}}
							/>
						)}
					</div>

					{/* Band 4: Bottom Execution Dock (Mode + Effort) */}
					{!isCatalogPending && !showLocalModelLoading ? (
						<ExecutionDock
							modeFamily={activeModeFamily}
							activeModelId={selectedId}
							onSelectModeModel={(entry) => {
								setModel({ providerID: entry.providerID, modelID: entry.modelID });
							}}
						/>
					) : null}
				</div>
			</ModelSelectorContent>
		</ModelSelectorRoot>
	);
};

const ProviderStripSkeleton: FC = () => (
	<div className="flex items-center gap-1 border-b px-1.5 py-1.5" aria-hidden>
		<Skeleton className="h-6 w-16 rounded-md" />
		<Skeleton className="h-6 w-14 rounded-md" />
		<Skeleton className="h-6 w-16 rounded-md" />
		<Skeleton className="h-6 w-18 rounded-md" />
	</div>
);

const ProviderStrip: FC<{
	providers: readonly KiloProviderGroup[];
	selectedRail: RailSelection | undefined;
	onSelectRail: (rail: RailSelection) => void;
	sourceProviderId?: string | undefined;
}> = ({ providers, selectedRail, onSelectRail, sourceProviderId }) => {
	const scrollRef = useRef<HTMLDivElement>(null);
	const { edges, update } = useHorizontalScrollEdges(scrollRef);

	const scrollByStep = (direction: -1 | 1) => {
		const viewport = scrollRef.current;
		if (!viewport) return;
		viewport.scrollBy({
			left: direction * Math.max(viewport.clientWidth - 64, 80),
			behavior: "smooth",
		});
	};

	const maskImage =
		edges.left && edges.right
			? "linear-gradient(to right, transparent 0, transparent 30px, black 46px, black calc(100% - 46px), transparent calc(100% - 30px), transparent 100%)"
			: edges.left
				? "linear-gradient(to right, transparent 0, transparent 30px, black 46px)"
				: edges.right
					? "linear-gradient(to left, transparent 0, transparent 30px, black 46px)"
					: undefined;

	return (
		<div className="relative border-b">
			<div
				ref={scrollRef}
				role="tablist"
				aria-label="Providers"
				data-qa-id="kilo-model-selector-rail"
				className="no-scrollbar flex items-center gap-0.5 overflow-x-auto overscroll-x-contain px-1.5 py-1.5"
				style={maskImage ? { maskImage } : undefined}
				onScroll={update}
			>
				<ProviderTabButton
					label="Favorites"
					shortLabel="Pinned"
					selected={selectedRail === "favorites"}
					onSelect={() => onSelectRail("favorites")}
					data-qa-id="kilo-model-selector-rail-favorites"
				>
					<StarIcon
						className={cn(
							"size-3 shrink-0",
							selectedRail === "favorites" ? "fill-current text-yellow-500" : "fill-current",
						)}
						aria-hidden="true"
					/>
				</ProviderTabButton>

				{providers.map((provider) => {
					const isSelected = provider.id === selectedRail;
					const isLocalProvider = provider.id === sourceProviderId;
					const isSelectable = provider.connected || isLocalProvider;
					const shortLabel = compactProviderLabel(provider, sourceProviderId);
					return (
						<ProviderTabButton
							key={provider.id}
							label={isSelectable ? provider.name : `${provider.name} — not connected`}
							shortLabel={shortLabel}
							selected={isSelected}
							disabled={!isSelectable}
							onSelect={() => onSelectRail(provider.id)}
							data-qa-id={`kilo-model-selector-rail-${provider.id}`}
						>
							<ProviderIcon
								provider={provider.id}
								variant={isSelected ? "color" : "mono"}
								size={13}
								fallbackLabel={provider.name}
								className="size-3.5 shrink-0"
							/>
						</ProviderTabButton>
					);
				})}
			</div>

			{edges.left ? (
				<div
					className="pointer-events-none absolute inset-y-0 left-1.5 z-10 flex items-center"
					data-qa-id="kilo-model-selector-rail-more-left"
				>
					<Button
						type="button"
						variant="ghost"
						size="icon-xs"
						className="pointer-events-auto"
						aria-label="Scroll providers left"
						onClick={() => scrollByStep(-1)}
						onKeyDown={(event) => event.stopPropagation()}
					>
						<ChevronLeftIcon className="size-3.5" aria-hidden="true" />
					</Button>
				</div>
			) : null}

			{edges.right ? (
				<div
					className="pointer-events-none absolute inset-y-0 right-1.5 z-10 flex items-center"
					data-qa-id="kilo-model-selector-rail-more-right"
				>
					<Button
						type="button"
						variant="ghost"
						size="icon-xs"
						className="pointer-events-auto"
						aria-label="Scroll providers right"
						onClick={() => scrollByStep(1)}
						onKeyDown={(event) => event.stopPropagation()}
					>
						<ChevronRightIcon className="size-3.5" aria-hidden="true" />
					</Button>
				</div>
			) : null}
		</div>
	);
};

const ProviderTabButton: FC<{
	label: string;
	shortLabel: string;
	selected: boolean;
	disabled?: boolean;
	onSelect: () => void;
	children: ReactNode;
	"data-qa-id"?: string;
}> = ({
	label,
	shortLabel,
	selected,
	disabled = false,
	onSelect,
	children,
	"data-qa-id": qaId,
}) => (
	<button
		type="button"
		role="tab"
		aria-label={label}
		aria-selected={selected}
		disabled={disabled}
		data-qa-id={qaId}
		className={cn(
			"flex h-6 shrink-0 cursor-pointer items-center gap-1.5 rounded-md px-2 text-xs whitespace-nowrap transition-colors outline-none",
			selected
				? "bg-foreground/10 text-foreground font-medium"
				: "text-muted-foreground hover:bg-foreground/6 hover:text-foreground font-normal",
			disabled && "cursor-not-allowed opacity-45 hover:bg-transparent",
		)}
		onClick={() => {
			if (!disabled) onSelect();
		}}
		onKeyDown={(event: KeyboardEvent<HTMLButtonElement>) => {
			if (isListNavigationKey(event.key)) return;
			event.stopPropagation();
		}}
	>
		{children}
		<span>{shortLabel}</span>
	</button>
);

const ExecutionDock: FC<{
	modeFamily: ModelModeFamily | undefined;
	activeModelId: string | undefined;
	onSelectModeModel: (model: KiloCatalogModel) => void;
}> = ({ modeFamily, activeModelId, onSelectModeModel }) => {
	const { efforts, effort, setEffort } = useModelSelectorContext();
	const activeModeOption = modeFamily?.options.find((option) => option.model.id === activeModelId);
	const stackModeRow = (modeFamily?.options.length ?? 0) > 3;
	const stackEffortRow = (efforts?.length ?? 0) > 4;

	const stopListNavigation = (event: KeyboardEvent<HTMLDivElement>) => {
		if (isListNavigationKey(event.key)) {
			event.stopPropagation();
		}
	};

	return (
		<div
			data-qa-id="kilo-model-selector-dock"
			className="bg-muted/35 flex flex-col gap-2 border-t px-3 py-2.5"
			onKeyDown={stopListNavigation}
		>
			{/* Mode Row (shown when the active model has Fast / UltraCode / etc. siblings) */}
			{modeFamily && modeFamily.options.length > 1 ? (
				<div
					data-qa-id="kilo-model-selector-mode"
					className={cn(
						"flex gap-2",
						stackModeRow ? "flex-col" : "items-center justify-between gap-2.5",
					)}
				>
					<div className="flex min-w-0 flex-col">
						<span className="text-foreground text-xs leading-4 font-medium">Mode</span>
						<span className="text-muted-foreground truncate text-[10.5px] leading-3.5">
							{activeModeOption?.hint ?? "Default speed & pricing"}
						</span>
					</div>
					<div
						role="radiogroup"
						aria-label="Model mode"
						className={cn(
							"bg-muted/85 border-border grid auto-cols-fr grid-flow-col rounded-md border p-0.5",
							stackModeRow ? "w-full" : "min-w-52 shrink-0",
						)}
					>
						{modeFamily.options.map((option) => {
							const active = option.model.id === activeModelId;
							return (
								<button
									key={option.id}
									type="button"
									role="radio"
									aria-checked={active}
									data-qa-id={`kilo-model-selector-mode-option-${option.id}`}
									className={cn(
										"flex h-6 cursor-pointer items-center justify-center gap-1 rounded-[5px] px-1.5 text-[11.5px] whitespace-nowrap transition-all outline-none",
										active
											? "bg-card text-foreground font-semibold shadow-xs"
											: "text-muted-foreground hover:text-foreground font-medium",
									)}
									onClick={() => onSelectModeModel(option.model)}
								>
									{option.icon ? <ModeGlyph icon={option.icon} /> : null}
									<span>{option.label}</span>
								</button>
							);
						})}
					</div>
				</div>
			) : null}

			{/* Effort Row */}
			<div
				data-qa-id="kilo-model-selector-effort"
				className={cn(
					"flex gap-2",
					stackEffortRow ? "flex-col" : "items-center justify-between gap-2.5",
				)}
			>
				<div className="flex min-w-0 flex-col">
					<span className="text-foreground text-xs leading-4 font-medium">Effort</span>
					<span className="text-muted-foreground truncate text-[10.5px] leading-3.5">
						{effortHint(efforts?.length ? effort : undefined)}
					</span>
				</div>
				{efforts?.length ? (
					<div
						role="radiogroup"
						aria-label="Reasoning effort"
						className={cn(
							"bg-muted/85 border-border grid auto-cols-fr grid-flow-col rounded-md border p-0.5",
							stackEffortRow ? "w-full" : "min-w-52 shrink-0",
						)}
					>
						{efforts.map((option) => {
							const active = effort === option.id;
							const mode = knownModelMode(option.id);
							return (
								<button
									key={option.id}
									type="button"
									role="radio"
									aria-checked={active}
									data-qa-id={`kilo-model-selector-effort-option-${option.id}`}
									className={cn(
										"flex h-6 cursor-pointer items-center justify-center gap-1 rounded-[5px] px-1.5 text-[11.5px] whitespace-nowrap transition-all outline-none",
										active
											? "bg-card text-foreground font-semibold shadow-xs"
											: "text-muted-foreground hover:text-foreground font-medium",
									)}
									onClick={() => setEffort(option.id)}
								>
									{mode ? (
										<ModeGlyph icon={mode.icon} />
									) : (
										<EffortSignalBars level={effortBarsLevel(option.id, efforts)} />
									)}
									<span>{option.name}</span>
								</button>
							);
						})}
					</div>
				) : (
					<div className="border-border text-muted-foreground flex h-7 min-w-52 shrink-0 items-center justify-center rounded-md border border-dashed text-[11.5px]">
						Fixed reasoning
					</div>
				)}
			</div>
		</div>
	);
};

const GatewayModelFilter: FC<{
	selectedCosts: ReadonlySet<GatewayCostFilter>;
	publishers: readonly { id: string; label: string }[];
	selectedPublishers: ReadonlySet<string>;
	onCostCheckedChange: (cost: GatewayCostFilter, checked: boolean) => void;
	onPublisherCheckedChange: (publisher: string, checked: boolean) => void;
	onClear: () => void;
}> = ({
	selectedCosts,
	publishers,
	selectedPublishers,
	onCostCheckedChange,
	onPublisherCheckedChange,
	onClear,
}) => {
	const activeCount = selectedCosts.size + selectedPublishers.size;
	return (
		<DropdownMenu>
			<DropdownMenuTrigger
				render={
					<Button
						type="button"
						variant="ghost"
						size="icon-xs"
						className="data-active:text-primary-soft-foreground data-active:hover:text-primary-soft-foreground data-active:data-open:text-primary-soft-foreground"
						data-active={activeCount > 0 || undefined}
						aria-label={activeCount ? `Filter models, ${activeCount} active` : "Filter models"}
						data-qa-id="kilo-model-filter-trigger"
						onKeyDown={(event: KeyboardEvent<HTMLButtonElement>) => event.stopPropagation()}
					/>
				}
			>
				<ListFilterIcon className="size-3.5" aria-hidden="true" />
			</DropdownMenuTrigger>
			<DropdownMenuContent
				align="end"
				side="bottom"
				className="max-h-72"
				data-qa-id="kilo-model-filter-content"
				onKeyDown={(event) => event.stopPropagation()}
			>
				<DropdownMenuGroup>
					<DropdownMenuSub>
						<DropdownMenuSubTrigger className="w-full" data-qa-id="kilo-model-filter-cost-trigger">
							<span className="flex min-w-0 flex-1 items-center">
								Cost
								{selectedCosts.size > 0 ? (
									<span className="text-muted-foreground ml-auto">{selectedCosts.size}</span>
								) : null}
							</span>
						</DropdownMenuSubTrigger>
						<DropdownMenuSubContent onKeyDown={(event) => event.stopPropagation()}>
							<DropdownMenuGroup>
								{GATEWAY_COST_OPTIONS.map(({ id, label }) => (
									<DropdownMenuCheckboxItem
										key={id}
										checked={selectedCosts.has(id)}
										closeOnClick={false}
										data-qa-id={`kilo-model-filter-cost-${id}`}
										onCheckedChange={(checked) => onCostCheckedChange(id, checked === true)}
									>
										{label}
									</DropdownMenuCheckboxItem>
								))}
							</DropdownMenuGroup>
						</DropdownMenuSubContent>
					</DropdownMenuSub>
					{publishers.length > 0 ? (
						<DropdownMenuSub>
							<DropdownMenuSubTrigger
								className="w-full"
								data-qa-id="kilo-model-filter-publisher-trigger"
							>
								<span className="flex min-w-0 flex-1 items-center">
									Publisher
									{selectedPublishers.size > 0 ? (
										<span className="text-muted-foreground ml-auto">{selectedPublishers.size}</span>
									) : null}
								</span>
							</DropdownMenuSubTrigger>
							<DropdownMenuSubContent
								className={cn(
									"max-h-72 overflow-y-auto",
									publishers.length > 10 && "overflow-y-scroll",
								)}
								data-qa-id="kilo-model-filter-publisher-content"
								onKeyDown={(event) => event.stopPropagation()}
							>
								<DropdownMenuGroup className="p-1">
									{publishers.map(({ id, label }) => (
										<DropdownMenuCheckboxItem
											key={id}
											checked={selectedPublishers.has(id)}
											closeOnClick={false}
											data-qa-id={`kilo-model-filter-publisher-${id}`}
											onCheckedChange={(checked) => onPublisherCheckedChange(id, checked === true)}
										>
											{label}
										</DropdownMenuCheckboxItem>
									))}
								</DropdownMenuGroup>
							</DropdownMenuSubContent>
						</DropdownMenuSub>
					) : null}
				</DropdownMenuGroup>
				{activeCount > 0 ? (
					<>
						<DropdownMenuSeparator />
						<DropdownMenuGroup>
							<DropdownMenuItem data-qa-id="kilo-model-filter-clear" onClick={onClear}>
								Clear all
							</DropdownMenuItem>
						</DropdownMenuGroup>
					</>
				) : null}
			</DropdownMenuContent>
		</DropdownMenu>
	);
};

function GatewaySignInItem({ onSignIn }: { onSignIn: () => void }) {
	const { setOpen } = useModelSelectorContext();

	return (
		<CommandItem
			ref={suppressCmdkScrollIntoView}
			value={SIGN_IN_ITEM_ID}
			keywords={["connect", "login", "kilo"]}
			data-qa-id="kilo-model-selector-signin"
			onSelect={() => {
				setOpen(false);
				onSignIn();
			}}
			className="group/model-item items-start gap-2 rounded-md py-1.5 ps-2 pe-2 [&>svg:last-child]:hidden"
		>
			<span className="flex h-5 shrink-0 items-center [&_svg]:size-3.5">
				<ProviderIcon provider="kilo" variant="color" size={14} fallbackLabel="Kilo" />
			</span>
			<span className="flex min-w-0 flex-1 flex-col">
				<span className="truncate font-medium">Connect to Kilo</span>
				<span className="text-muted-foreground truncate text-xs">Use your models and credits</span>
			</span>
			<span className="mt-0.5 flex size-5 shrink-0 items-center justify-center">
				<ArrowRightIcon className="text-muted-foreground size-3.5" />
			</span>
		</CommandItem>
	);
}

const MODEL_CATALOG_SKELETON_ROWS = 5;
const MODEL_LIST_SKELETON_NAME_WIDTHS = ["7.5rem", "9rem", "6.5rem", "8.25rem", "7rem"] as const;

const ModelListSkeleton: FC = () => (
	<div className="scroll-fade max-h-56 space-y-1 overflow-hidden px-2 py-2" aria-hidden>
		{Array.from({ length: MODEL_CATALOG_SKELETON_ROWS }, (_, index) => (
			<div key={index} className="flex h-8 items-center gap-2 rounded-md px-2">
				<Skeleton className="size-3.5 shrink-0 rounded-sm" />
				<Skeleton className="h-3.5" style={{ width: MODEL_LIST_SKELETON_NAME_WIDTHS[index] }} />
				<Skeleton className="ml-auto size-3.5 shrink-0 rounded-sm" />
			</div>
		))}
	</div>
);

interface CatalogListProps {
	models: readonly KiloCatalogModel[];
	currentModelId: string | undefined;
	modeIndex: ModelModeIndex;
	favoriteIds: ReadonlySet<string>;
	showProviderIcons: boolean;
	showSignInItem: boolean;
	onSignIn: () => void;
	emptyContent: ReactNode;
	scrollToHighlightedRef: MutableRefObject<(id: string) => void>;
	isListScrollingRef: MutableRefObject<boolean>;
	onCommitModel: () => void;
	onToggleFavorite: (model: KiloCatalogModel) => void;
}

function catalogListEntries(
	models: readonly KiloCatalogModel[],
	sections: readonly CatalogModelSection[] | undefined,
): readonly CatalogListEntry[] {
	return sections
		? sections.flatMap((section): CatalogListEntry[] => [
				{ kind: "section", id: section.id, label: section.label },
				...section.models.map((model) => ({ kind: "model" as const, model })),
			])
		: models.map((model) => ({ kind: "model", model }));
}

const VirtualizedCatalogList: FC<
	CatalogListProps & { sections?: readonly CatalogModelSection[] | undefined }
> = ({ sections, ...props }) => (
	<VirtualizedCatalogRows {...props} listEntries={catalogListEntries(props.models, sections)} />
);

const VirtualizedCatalogRows: FC<
	CatalogListProps & { listEntries: readonly CatalogListEntry[] }
> = ({
	models,
	listEntries,
	currentModelId,
	modeIndex,
	favoriteIds,
	showProviderIcons,
	showSignInItem,
	onSignIn,
	emptyContent,
	scrollToHighlightedRef,
	isListScrollingRef,
	onCommitModel,
	onToggleFavorite,
}) => {
	"use no memo";
	// TanStack's useVirtualizer mutates one instance in place, so memoizing its readers would show stale rows.
	const listRef = useRef<HTMLDivElement>(null);
	const [infoCardHandle] = useState(() => createHoverCardHandle<KiloCatalogModel>());
	const infoCardActionsRef = useRef<HoverCardActions>(null);
	// This component opts out of React Compiler with "use no memo" above.
	// react-doctor-disable-next-line react-hooks-js/incompatible-library
	const virtualizer = useVirtualizer({
		count: listEntries.length,
		getScrollElement: () => listRef.current,
		estimateSize: (index) => {
			const entry = listEntries[index];
			if (entry?.kind === "section") return index === 0 ? 28 : 32;
			return MODEL_ROW_ESTIMATE_PX;
		},
		overscan: MODEL_LIST_OVERSCAN,
		getItemKey: (index) => {
			const entry = listEntries[index];
			if (!entry) return index;
			return entry.kind === "section" ? `section:${entry.id}` : entry.model.id;
		},
		onChange: (instance) => {
			isListScrollingRef.current = instance.isScrolling;
			if (instance.isScrolling) infoCardActionsRef.current?.close();
		},
	});

	useLayoutEffect(() => {
		scrollToHighlightedRef.current = (id) => {
			if (id === SIGN_IN_ITEM_ID) {
				listRef.current?.scrollTo({ top: 0 });
				return;
			}
			const index = listEntries.findIndex(
				(entry) => entry.kind === "model" && entry.model.id === id,
			);
			if (index >= 0) {
				virtualizer.scrollToIndex(index, { align: "auto" });
			}
		};
	});

	const virtualItems = virtualizer.getVirtualItems();

	return (
		<>
			<ModelSelectorList
				ref={listRef}
				showScrollbar
				className={cn(
					"scroll-fade-y min-h-0 flex-1 px-1.5 py-1.5",
					models.length === 0 && "[&_[cmdk-list-sizer]]:h-full",
				)}
				data-qa-id="kilo-model-selector-list"
				onScroll={() => {
					isListScrollingRef.current = true;
					infoCardActionsRef.current?.close();
				}}
			>
				{showSignInItem ? <GatewaySignInItem onSignIn={onSignIn} /> : null}
				{models.length === 0 ? (
					<ModelSelectorEmpty className="flex h-full items-center justify-center p-0">
						{emptyContent}
					</ModelSelectorEmpty>
				) : null}
				{models.length > 0 ? (
					<div
						className="relative w-full"
						style={{ height: virtualizer.getTotalSize() }}
						data-qa-id="kilo-model-selector-virtual-list"
					>
						{virtualItems.map((virtualRow) => {
							const entry = listEntries[virtualRow.index];
							if (!entry) return null;
							if (entry.kind === "section") {
								return (
									<div
										key={`section:${entry.id}`}
										data-index={virtualRow.index}
										ref={virtualizer.measureElement}
										className="absolute top-0 left-0 w-full"
										style={{ transform: `translateY(${virtualRow.start}px)` }}
									>
										<h3
											className={cn(
												"text-muted-foreground px-2 py-1.5 text-xs font-medium",
												virtualRow.index > 0 && "pt-2.5",
											)}
											data-qa-id={`kilo-model-section-${entry.id}`}
										>
											{entry.label}
										</h3>
									</div>
								);
							}
							const model = entry.model;
							return (
								<div
									key={model.id}
									data-index={virtualRow.index}
									ref={virtualizer.measureElement}
									className="absolute top-0 left-0 w-full"
									style={{ transform: `translateY(${virtualRow.start}px)` }}
								>
									<CatalogModelItem
										model={model}
										isCurrent={model.id === currentModelId}
										modeFamily={modeIndex.familyByModelId.get(model.id)}
										isFavorite={favoriteIds.has(model.id)}
										showProviderIcon={showProviderIcons}
										tooltipsDisabled={virtualizer.isScrolling}
										infoCardHandle={infoCardHandle}
										onDoubleClick={onCommitModel}
										onToggleFavorite={() => onToggleFavorite(model)}
									/>
								</div>
							);
						})}
					</div>
				) : null}
			</ModelSelectorList>
			<ModelInfoHoverCard handle={infoCardHandle} actionsRef={infoCardActionsRef} />
		</>
	);
};

const LocalModelServerEmptyState: FC<{ onAddModel: () => void }> = ({ onAddModel }) => (
	<Empty className="py-4">
		<EmptyHeader>
			<EmptyMedia variant="icon">
				<ServerIcon aria-hidden="true" />
			</EmptyMedia>
			<EmptyTitle>Run AI on your device</EmptyTitle>
			<EmptyDescription>
				Private local inference that keeps your prompts, outputs, and data under your control.
			</EmptyDescription>
		</EmptyHeader>
		<EmptyContent>
			<Button type="button" size="sm" onClick={onAddModel}>
				<PlusIcon data-icon="inline-start" aria-hidden="true" />
				Add a local model
			</Button>
		</EmptyContent>
	</Empty>
);

const LocalModelServerSettingsButton: FC<{ onClick: () => void }> = ({ onClick }) => {
	const label = "Server settings";
	return (
		<Tooltip>
			<TooltipTrigger
				render={
					<Button
						type="button"
						variant="ghost"
						size="icon-xs"
						aria-label={label}
						data-qa-id="kilo-local-model-settings"
						onClick={onClick}
						onKeyDown={(event: KeyboardEvent<HTMLButtonElement>) => event.stopPropagation()}
					/>
				}
			>
				<SettingsIcon className="size-3.5" aria-hidden="true" />
			</TooltipTrigger>
			<TooltipContent side="bottom">{label}</TooltipContent>
		</Tooltip>
	);
};

const MODEL_BADGE_CLASS = "h-4 px-1.5 text-[9.5px] font-semibold tracking-wide uppercase";

function isFreeCatalogModel(model: KiloCatalogModel): boolean {
	return model.isFree === true || model.details?.isFree === true;
}

/** Mirrors the Kilo extension: BYOK supersedes Free (the user's key is billed). */
function showsFreeLabel(model: KiloCatalogModel): boolean {
	return isFreeCatalogModel(model) && model.hasByok !== true;
}

const ModelNameBadges: FC<{ model: KiloCatalogModel; disabled: boolean }> = ({
	model,
	disabled,
}) => {
	const isFree = isFreeCatalogModel(model);
	const showsFree = showsFreeLabel(model);
	const hasByok = model.hasByok === true;
	if (!isFree && !hasByok) return null;
	return (
		<span
			className="inline-flex shrink-0 items-center gap-1"
			data-qa-id={`kilo-model-badges-${model.id}`}
		>
			{hasByok ? (
				<Badge
					variant="soft"
					className={MODEL_BADGE_CLASS}
					data-qa-id={`kilo-model-byok-badge-${model.id}`}
				>
					BYOK
				</Badge>
			) : null}
			{showsFree ? (
				<span
					className="bg-success/15 text-success inline-flex h-4 items-center rounded px-1.5 text-[9.5px] font-semibold tracking-wide uppercase"
					data-qa-id={`kilo-model-free-label-${model.id}`}
				>
					Free
				</span>
			) : null}
			{isFree ? (
				<Tooltip disabled={disabled}>
					<TooltipTrigger
						render={
							<span
								className="text-muted-foreground inline-flex items-center"
								aria-label="Data may be used for training."
								data-qa-id={`kilo-model-data-training-${model.id}`}
							>
								<BookOpenCheckIcon className="size-3" aria-hidden="true" />
							</span>
						}
					/>
					<TooltipContent side="top">Data may be used for training.</TooltipContent>
				</Tooltip>
			) : null}
		</span>
	);
};

const CatalogModelItem: FC<{
	model: KiloCatalogModel;
	isCurrent: boolean;
	modeFamily?: ModelModeFamily | undefined;
	isFavorite: boolean;
	showProviderIcon: boolean;
	tooltipsDisabled: boolean;
	infoCardHandle: HoverCardHandle<KiloCatalogModel>;
	onDoubleClick: () => void;
	onToggleFavorite: () => void;
}> = ({
	model,
	isCurrent,
	modeFamily,
	isFavorite,
	showProviderIcon,
	tooltipsDisabled,
	infoCardHandle,
	onDoubleClick,
	onToggleFavorite,
}) => {
	const alternateModes = modeFamily?.options.slice(1) ?? [];
	const primaryAlternateMode = alternateModes[0];
	const item = (
		<ModelSelectorItem
			model={model}
			showCheck={false}
			closeOnSelect={false}
			className="group/model-item h-8 gap-2 px-2 py-0"
			data-current={isCurrent || undefined}
			data-auto-free={isFreeCatalogModel(model) ? "1" : undefined}
			data-qa-id={`kilo-model-option-${model.id}`}
			ref={suppressCmdkScrollIntoView}
			onDoubleClick={onDoubleClick}
		>
			{showProviderIcon ? (
				<span
					className="flex size-3.5 shrink-0 items-center justify-center"
					data-qa-id={`kilo-model-option-provider-${model.id}`}
				>
					<ProviderIcon
						provider={model.providerID}
						variant="color"
						size={13}
						fallbackLabel={model.providerName ?? model.providerID}
					/>
				</span>
			) : null}
			<span className="flex min-w-0 flex-1 items-center gap-1.5">
				<span
					data-slot="model-option-name"
					className={cn(
						"truncate text-[12.5px] leading-5",
						isCurrent ? "font-medium" : "font-normal",
					)}
				>
					{model.name}
				</span>
				{isCurrent ? (
					<span className="text-foreground flex shrink-0 items-center justify-center">
						<CheckIcon className="size-3.5" aria-hidden="true" />
						<span className="sr-only">Current model</span>
					</span>
				) : null}
			</span>
			<span className="flex shrink-0 items-center gap-1.5">
				<ModelNameBadges model={model} disabled={tooltipsDisabled} />
				{primaryAlternateMode?.icon ? (
					<Tooltip disabled={tooltipsDisabled}>
						<TooltipTrigger
							render={
								<span
									className="text-muted-foreground inline-flex items-center"
									aria-label={`Modes available: ${alternateModes.map((m) => m.label).join(", ")}`}
									data-qa-id={`kilo-model-modes-${model.id}`}
								>
									<ModeGlyph icon={primaryAlternateMode.icon} />
								</span>
							}
						/>
						<TooltipContent side="top">
							{alternateModes.length === 1
								? `${primaryAlternateMode.label} mode available`
								: `Modes: ${alternateModes.map((m) => m.label).join(", ")}`}
						</TooltipContent>
					</Tooltip>
				) : null}
				{showsCostIndicator(model) ? (
					<ModelCostIndicator
						tier={model.costTier}
						modelId={model.id}
						disabled={tooltipsDisabled}
					/>
				) : null}
				<Tooltip disabled={tooltipsDisabled}>
					<TooltipTrigger
						render={
							<Button
								type="button"
								size="icon-xs"
								variant="ghost"
								className={cn(
									"size-5 shrink-0 opacity-0 transition-opacity hover:opacity-100 group-hover/model-item:opacity-100 focus-visible:opacity-100",
									isFavorite && "opacity-100",
								)}
								aria-label={isFavorite ? "Remove from favorites" : "Add to favorites"}
								data-qa-id={`kilo-model-favorite-${model.id}`}
								onClick={(event: MouseEvent<HTMLButtonElement>) => {
									event.preventDefault();
									event.stopPropagation();
									onToggleFavorite();
								}}
								onKeyDown={(event: KeyboardEvent<HTMLButtonElement>) => {
									if (isListNavigationKey(event.key)) return;
									event.stopPropagation();
								}}
								onPointerDown={(event: PointerEvent<HTMLButtonElement>) => {
									event.stopPropagation();
								}}
							>
								<StarIcon
									className={cn("size-3", isFavorite && "fill-current text-yellow-500")}
									aria-hidden="true"
								/>
							</Button>
						}
					/>
					<TooltipContent side="top">
						{isFavorite ? "Remove from favorites" : "Add to favorites"}
					</TooltipContent>
				</Tooltip>
			</span>
		</ModelSelectorItem>
	);

	if (model.providerID !== KILO_PROVIDER_ID) return item;

	return (
		<HoverCardTrigger
			handle={infoCardHandle}
			payload={model}
			delay={MODEL_INFO_HOVER_OPEN_DELAY_MS}
			closeDelay={MODEL_INFO_HOVER_CLOSE_DELAY_MS}
			render={<div className="w-full" />}
		>
			{item}
		</HoverCardTrigger>
	);
};

/** Shows sub-cent amounts with an extra digit so they are not mistaken for free. */
function formatDollars(value: number): string {
	return `$${value.toFixed(value > 0 && value < 0.01 ? 3 : 2)}`;
}

function formatPrice(value: number): string {
	return `${formatDollars(value)}/1M`;
}

function formatTokenLimit(value: number): string {
	return new Intl.NumberFormat("en-US", {
		notation: "compact",
		maximumFractionDigits: value >= 1_000_000 ? 2 : 0,
	}).format(value);
}

function primaryModelMetric(model: KiloCatalogModel): { label: string; value: string } | undefined {
	const details = model.details;
	if (details?.kiloBenchScore !== undefined) {
		return {
			label: "Kilo Bench completion",
			value: `${(details.kiloBenchScore * 100).toFixed(1)}%`,
		};
	}
	if (details?.codingIndex !== undefined) {
		return { label: "Coding index", value: details.codingIndex.toFixed(1) };
	}
	if (details?.codeModeRank !== undefined) {
		return { label: "Code mode rank", value: `#${details.codeModeRank}` };
	}
	return undefined;
}

const EnkryptRiskIndicator: FC<{ value: number }> = ({ value }) => {
	const display = value.toFixed(1);
	const marker = value < 100 / 3 ? "bg-success" : value < 200 / 3 ? "bg-warning" : "bg-destructive";
	return (
		// A native <meter> renders only its own gauge and hides children, so it can't show the score text.
		// react-doctor-disable-next-line react-doctor/prefer-tag-over-role
		<div
			role="meter"
			aria-label="Enkrypt risk score"
			aria-valuemin={0}
			aria-valuemax={100}
			aria-valuenow={value}
			aria-valuetext={`${display} out of 100. Lower is safer.`}
			className="flex shrink-0 items-center gap-2"
		>
			<span className={cn("size-2 shrink-0 rounded-full", marker)} aria-hidden="true" />
			<span className="whitespace-nowrap tabular-nums">
				<span className="text-sm font-medium">{display}</span>
				<span className="text-muted-foreground text-xs"> / 100</span>
			</span>
		</div>
	);
};

const ModelInfoHoverCard: FC<{
	handle: HoverCardHandle<KiloCatalogModel>;
	actionsRef: RefObject<HoverCardActions | null>;
}> = ({ handle, actionsRef }) => (
	<HoverCard handle={handle} actionsRef={actionsRef}>
		{({ payload: model }) =>
			model ? (
				<HoverCardContent
					side="right"
					align="center"
					sideOffset={10}
					collisionAvoidance={MODEL_SELECTOR_COLLISION_AVOIDANCE}
					className="max-h-[calc(100dvh-2rem)] w-80 gap-3.5 overflow-y-auto p-3"
					data-qa-id={`kilo-model-info-card-${model.id}`}
				>
					<ModelInfoCardBody model={model} />
				</HoverCardContent>
			) : null
		}
	</HoverCard>
);

const ModelInfoCardBody: FC<{ model: KiloCatalogModel }> = ({ model }) => {
	const os = useDomainObject(KernelOs);
	const details = model.details;
	const primaryMetric = primaryModelMetric(model);
	const publisher = gatewayPublisherId(model);
	const logoProvider = publisher && publisher !== "other" ? publisher : model.providerID;
	const modelPageUrl = details?.modelPageSlug
		? `${KILO_MODEL_PAGE_BASE_URL}${details.modelPageSlug}`
		: undefined;
	const facts = details
		? [
				details.inputPricePerMillion !== undefined
					? { label: "Input", value: formatPrice(details.inputPricePerMillion) }
					: undefined,
				details.outputPricePerMillion !== undefined
					? { label: "Output", value: formatPrice(details.outputPricePerMillion) }
					: undefined,
				details.averageAttemptCostUsd !== undefined
					? { label: "Avg. attempt", value: formatDollars(details.averageAttemptCostUsd) }
					: undefined,
				details.contextWindow !== undefined
					? { label: "Context", value: `${formatTokenLimit(details.contextWindow)} tokens` }
					: undefined,
				details.maxOutputTokens !== undefined
					? { label: "Max output", value: `${formatTokenLimit(details.maxOutputTokens)} tokens` }
					: undefined,
				model.hasByok === true
					? { label: "Billing", value: "BYOK" }
					: details.isFree === true
						? { label: "Billing", value: "Free" }
						: undefined,
				details.mayTrainOnYourPrompts !== undefined
					? { label: "Prompt training", value: details.mayTrainOnYourPrompts ? "May" : "No" }
					: undefined,
			].filter((fact): fact is { label: string; value: string } => fact !== undefined)
		: [];

	return (
		<>
			<div className="flex flex-col gap-1.5 text-sm">
				<div className="flex items-center gap-2">
					<span
						className="inline-flex shrink-0"
						data-qa-id={`kilo-model-info-logo-${model.id}`}
						data-provider={logoProvider}
					>
						<ProviderIcon
							provider={logoProvider}
							variant="color"
							size={14}
							fallback={<ProviderIcon provider="kilo" variant="color" size={14} />}
						/>
					</span>
					<h4 data-slot="model-info-title" className="min-w-0 truncate text-sm font-medium">
						{model.name}
					</h4>
				</div>
				<p
					data-slot="model-info-description"
					className="text-muted-foreground text-xs leading-normal"
				>
					{details?.description ?? model.description ?? "Model details are unavailable."}
				</p>
			</div>

			{primaryMetric ? (
				<div className="flex items-center justify-between gap-3 text-xs">
					<span className="text-muted-foreground text-xs">{primaryMetric.label}</span>
					<span className="text-sm font-medium tabular-nums">{primaryMetric.value}</span>
				</div>
			) : !details ? (
				<p className="text-muted-foreground text-xs">Detailed metrics are unavailable.</p>
			) : null}

			{details?.enkryptRiskScore !== undefined ? (
				<div className="flex items-center justify-between gap-3">
					<div className="flex flex-col gap-0">
						<span className="text-muted-foreground text-xs">Enkrypt risk score</span>
						<span className="text-muted-foreground text-2xs leading-3">Lower is safer</span>
					</div>
					<EnkryptRiskIndicator value={details.enkryptRiskScore} />
				</div>
			) : null}

			{facts.length > 0 ? (
				<dl className="grid grid-cols-2 gap-x-5 gap-y-3">
					{facts.map((fact) => (
						<div key={fact.label} className="flex min-w-0 flex-col gap-0.5">
							<dt className="text-muted-foreground text-2xs">{fact.label}</dt>
							<dd className="text-xs font-medium tabular-nums">{fact.value}</dd>
						</div>
					))}
				</dl>
			) : null}

			{modelPageUrl ? (
				<ExternalLink
					href={modelPageUrl}
					onOpen={(url) => void os?.methods.openExternal({ url }).catch(() => undefined)}
					className={buttonVariants({ variant: "ghost", size: "xs", className: "ml-auto" })}
				>
					View on Kilo <ArrowRightIcon data-icon="inline-end" />
				</ExternalLink>
			) : null}
		</>
	);
};

const ModelCostIndicator: FC<{ tier: ModelCostTier; modelId: string; disabled: boolean }> = ({
	tier,
	modelId,
	disabled,
}) => {
	const indicator = COST_INDICATORS[tier];
	return (
		<Tooltip disabled={disabled}>
			<TooltipTrigger
				render={
					<span
						className="text-muted-foreground font-mono text-[11px] tracking-tighter"
						aria-label={indicator.tooltip}
						data-qa-id={`kilo-model-cost-${modelId}`}
					>
						{indicator.dollars}
					</span>
				}
			/>
			<TooltipContent side="top">{indicator.tooltip}</TooltipContent>
		</Tooltip>
	);
};

// Re-export compound namespace for callers that want ModelSelector.*
export { ModelSelector };
