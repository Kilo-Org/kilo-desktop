import { useEffect, useEffectEvent, useRef, type ReactNode } from "react";

import type { Contribution } from "@kilo-desktop/kernel";
import { useExtensions } from "@kilo-desktop/kernel/web";
import { useLatestRef } from "@kilo-desktop/ui/hooks/use-latest-ref";

import {
	ModelSource,
	type ModelSourcePrepareOptions,
	type ModelSourceState,
} from "../../contracts";
import type { PromptModelRef } from "../runtime/prompt-options";
import type { ActiveModelSource } from "./ChatModelSelectionContext";

type Source = Contribution<typeof ModelSource>;

/** Loads a prompt's model first when a model source serves its provider. */
export async function prepareForPrompt(
	model: PromptModelRef,
	sources: readonly Source[],
	options?: ModelSourcePrepareOptions,
): Promise<{ readonly resolvedModel?: PromptModelRef } | void> {
	const source = sources.find((candidate) => candidate.metadata.aiProviderId === model.providerID);
	const result = await source?.implementation?.prepare?.(model.modelID, options);
	if (result?.modelId && result.modelId !== model.modelID) {
		return { resolvedModel: { providerID: model.providerID, modelID: result.modelId } };
	}
}

/** True when `model` belongs to a model source's downloadable catalog and isn't installed yet. */
export function isUninstalledSourceModel(
	source: ActiveModelSource | undefined,
	model: PromptModelRef | undefined,
): boolean {
	if (!source || !model || model.providerID !== source.providerId) return false;
	if (!source.catalogModels) return false;
	for (const entry of source.catalogModels) {
		for (const quant of entry.quantizations) {
			if (quant.targetModelId === model.modelID && !quant.installedModelId) return true;
		}
	}
	return false;
}

/** The window's model sources, latest at call time (for prompts sent later). */
export function useModelSourcesRef(): { readonly current: readonly Source[] } {
	return useLatestRef(useExtensions(ModelSource));
}

/**
 * Reads the first model source's live state for the picker and gives it to
 * `children`; `onModelsChanged` runs when its installed models change, so the
 * catalog can be read again. Keyed by contribution, so a replaced source
 * mounts its own `State` component.
 */
export function ModelSourceReader({
	onModelsChanged,
	children,
}: {
	readonly onModelsChanged: () => void;
	readonly children: (source: ActiveModelSource | undefined) => ReactNode;
}) {
	const source = useExtensions(ModelSource).find((candidate) => candidate.implementation);
	if (!source) return children(undefined);
	return (
		<SourceState key={source.key} source={source} onModelsChanged={onModelsChanged}>
			{children}
		</SourceState>
	);
}

function SourceState({
	source,
	onModelsChanged,
	children,
}: {
	readonly source: Source;
	readonly onModelsChanged: () => void;
	readonly children: (source: ActiveModelSource) => ReactNode;
}) {
	const { State } = source.implementation!;
	return (
		<State>
			{(state) => (
				<ActiveSource source={source} state={state} onModelsChanged={onModelsChanged}>
					{children}
				</ActiveSource>
			)}
		</State>
	);
}

function ActiveSource({
	source,
	state,
	onModelsChanged,
	children,
}: {
	readonly source: Source;
	readonly state: ModelSourceState;
	readonly onModelsChanged: () => void;
	readonly children: (source: ActiveModelSource) => ReactNode;
}) {
	const implementation = source.implementation!;
	const modelsKey = state.pending ? null : state.modelIds.join("\n");
	const seen = useRef<string | null>(modelsKey);
	const notify = useEffectEvent(onModelsChanged);
	useEffect(() => {
		if (modelsKey === null || modelsKey === seen.current) return;
		const first = seen.current === null;
		seen.current = modelsKey;
		if (!first) notify();
	}, [modelsKey]);
	const { aiProviderId: providerId, title, settingsSection } = source.metadata;
	const hasModels = state.modelIds.length > 0;
	return children({
		providerId,
		title,
		settingsSection,
		status: state.status,
		hasModels,
		pending: state.pending,
		chatOnlyModelIds: state.chatOnlyModelIds ?? [],
		lockedChatOnlyModelIds: state.lockedChatOnlyModelIds ?? [],
		...(state.catalogModels === undefined ? {} : { catalogModels: state.catalogModels }),
		...(state.modelBadges === undefined ? {} : { modelBadges: state.modelBadges }),
		...(state.catalogLoading === undefined ? {} : { catalogLoading: state.catalogLoading }),
		...(state.catalogNotices === undefined ? {} : { catalogNotices: state.catalogNotices }),
		start: implementation.start,
		selectCatalogQuantization: implementation.selectCatalogQuantization,
		openModelSettings: implementation.openModelSettings,
	});
}
