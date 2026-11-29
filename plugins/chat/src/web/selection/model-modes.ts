import type { KiloCatalogModel } from "./model-catalog";

export type ModelModeIcon = "zap" | "sparkles" | "target" | "gauge";

export interface ModelModeMeta {
	readonly id: string;
	readonly label: string;
	readonly hint: string;
	readonly icon: ModelModeIcon;
}

const KNOWN_MODES: Readonly<Record<string, ModelModeMeta>> = {
	fast: {
		id: "fast",
		label: "Fast",
		hint: "Faster responses · priority tier",
		icon: "zap",
	},
	ultracode: {
		id: "ultracode",
		label: "UltraCode",
		hint: "Dynamic workflow orchestration",
		icon: "sparkles",
	},
	nitro: {
		id: "nitro",
		label: "Nitro",
		hint: "Highest-throughput routing",
		icon: "zap",
	},
	exacto: {
		id: "exacto",
		label: "Exacto",
		hint: "High-accuracy tool routing",
		icon: "target",
	},
	priority: {
		id: "priority",
		label: "Priority",
		hint: "Priority processing tier",
		icon: "zap",
	},
	flex: {
		id: "flex",
		label: "Flex",
		hint: "Lower-cost flexible tier",
		icon: "gauge",
	},
};

const MODE_ORDER: readonly string[] = ["fast", "ultracode", "nitro", "exacto", "priority", "flex"];

const MODE_SUFFIX_PATTERN = /^(.*)[-:]([a-z]+)$/i;

export interface ModelModeOption {
	readonly id: string;
	readonly label: string;
	readonly hint: string;
	readonly icon?: ModelModeIcon;
	readonly model: KiloCatalogModel;
}

export interface ModelModeFamily {
	readonly baseModel: KiloCatalogModel;
	readonly options: readonly ModelModeOption[];
}

export interface ModelModeIndex {
	/** Lookup from any member model id (base or sibling) to its mode family. */
	readonly familyByModelId: ReadonlyMap<string, ModelModeFamily>;
	/** Mode metadata when a model id is a mode sibling rather than a base model. */
	readonly modeByModelId: ReadonlyMap<string, ModelModeMeta>;
}

/** Look up mode metadata for a known variant or mode suffix id (e.g. `fast`, `ultracode`). */
export function knownModelMode(id: string): ModelModeMeta | undefined {
	return KNOWN_MODES[id.toLowerCase()];
}

function parseModeSuffix(
	modelID: string,
): { baseModelID: string; mode: ModelModeMeta } | undefined {
	const match = MODE_SUFFIX_PATTERN.exec(modelID);
	if (!match?.[1] || !match[2]) return undefined;
	const mode = KNOWN_MODES[match[2].toLowerCase()];
	if (!mode) return undefined;
	return { baseModelID: match[1], mode };
}

function providerModelKey(providerID: string, modelID: string): string {
	return `${providerID}\0${modelID}`;
}

/**
 * Groups sibling mode models (e.g. `gpt-5.4-fast`, `claude-opus-4-6:fast`,
 * `model-ultracode`) under their base model within the same provider.
 *
 * A model is only folded when its exact base model exists in the same provider,
 * so standalone models whose name happens to contain a mode word are untouched.
 */
export function buildModelModeIndex(models: readonly KiloCatalogModel[]): ModelModeIndex {
	const byProviderModel = new Map<string, KiloCatalogModel>();
	const byId = new Map<string, KiloCatalogModel>();
	for (const model of models) {
		byProviderModel.set(providerModelKey(model.providerID, model.modelID), model);
		byId.set(model.id, model);
	}

	const siblingsByBaseId = new Map<string, { mode: ModelModeMeta; model: KiloCatalogModel }[]>();
	const modeByModelId = new Map<string, ModelModeMeta>();

	for (const model of models) {
		const parsed = parseModeSuffix(model.modelID);
		if (!parsed) continue;
		const base = byProviderModel.get(providerModelKey(model.providerID, parsed.baseModelID));
		if (!base || base.id === model.id) continue;
		modeByModelId.set(model.id, parsed.mode);
		const siblings = siblingsByBaseId.get(base.id) ?? [];
		siblings.push({ mode: parsed.mode, model });
		siblingsByBaseId.set(base.id, siblings);
	}

	const familyByModelId = new Map<string, ModelModeFamily>();
	for (const [baseId, siblings] of siblingsByBaseId) {
		const baseModel = byId.get(baseId);
		if (!baseModel) continue;
		siblings.sort((a, b) => MODE_ORDER.indexOf(a.mode.id) - MODE_ORDER.indexOf(b.mode.id));
		const options: ModelModeOption[] = [
			{
				id: "standard",
				label: "Standard",
				hint: "Default speed & pricing",
				model: baseModel,
			},
			...siblings.map(({ mode, model }) => ({
				id: mode.id,
				label: mode.label,
				hint: mode.hint,
				icon: mode.icon,
				model,
			})),
		];
		const family: ModelModeFamily = { baseModel, options };
		familyByModelId.set(baseModel.id, family);
		for (const sibling of siblings) {
			familyByModelId.set(sibling.model.id, family);
		}
	}

	return { familyByModelId, modeByModelId };
}

/**
 * Collapses mode sibling rows into their base model row while preserving order.
 * If a search matched only a mode sibling (e.g. searching "fast"), its base
 * model is promoted into the results so the family remains discoverable.
 */
export function foldModeSiblings(
	models: readonly KiloCatalogModel[],
	index: ModelModeIndex,
): readonly KiloCatalogModel[] {
	if (index.modeByModelId.size === 0) return models;
	const seen = new Set<string>();
	const folded: KiloCatalogModel[] = [];
	for (const model of models) {
		const target = index.modeByModelId.has(model.id)
			? (index.familyByModelId.get(model.id)?.baseModel ?? model)
			: model;
		if (seen.has(target.id)) continue;
		seen.add(target.id);
		folded.push(target);
	}
	return folded;
}
