import { createContext, useContext, type ReactNode } from "react";

import type {
	ComposerContext,
	ModelSourceCatalogBadge,
	ModelSourceCatalogModel,
	ModelSourceCatalogNotice,
	ModelSourceStatus,
} from "../../contracts";
import type { ModelSelectorEffortOption } from "./model-selector";
import type { KiloModelCatalog, KiloModelRef } from "./model-catalog";

/** The first `model-source` contribution as the picker uses it. */
export interface ActiveModelSource {
	readonly providerId: string;
	readonly title: string;
	readonly settingsSection?: string | undefined;
	readonly status: ModelSourceStatus | null;
	/** True when the source has models the Kilo catalog may not list yet. */
	readonly hasModels: boolean;
	/** True until the source's models are known. */
	readonly pending: boolean;
	/** Models served without tools or Kilo instructions (see `ModelSourceState`). */
	readonly chatOnlyModelIds: readonly string[];
	/** The chat-only models that cannot call tools (see `ModelSourceState`). */
	readonly lockedChatOnlyModelIds: readonly string[];
	readonly catalogModels?: readonly ModelSourceCatalogModel[];
	readonly modelBadges?: Readonly<Record<string, ModelSourceCatalogBadge>>;
	readonly catalogLoading?: boolean;
	readonly catalogNotices?: readonly ModelSourceCatalogNotice[];
	readonly start?: (() => Promise<void>) | undefined;
	readonly selectCatalogQuantization?:
		| ((
				catalogModelId: string,
				quantizationId: string,
				context: ComposerContext,
		  ) => Promise<{ readonly modelId: string }>)
		| undefined;
	/** Opens one model's settings at its coding tools (see `ModelSourceImplementation`). */
	readonly openModelSettings?: ((modelId: string) => Promise<void>) | undefined;
}

function sourceLists(
	source: ActiveModelSource | undefined,
	model: KiloModelRef | undefined,
	ids: (source: ActiveModelSource) => readonly string[],
	catalogFlag?: (entry: ModelSourceCatalogModel) => boolean | undefined,
): boolean {
	if (!source || !model || model.providerID !== source.providerId) return false;
	if (ids(source).includes(model.modelID)) return true;
	if (!catalogFlag || !source.catalogModels) return false;
	for (const entry of source.catalogModels) {
		if (!catalogFlag(entry)) continue;
		if (entry.quantizations.some((quant) => quant.targetModelId === model.modelID)) return true;
	}
	return false;
}

/** True when `model` is one its model source serves without tools or Kilo instructions. */
export function isChatOnlyModel(
	source: ActiveModelSource | undefined,
	model: KiloModelRef | undefined,
): boolean {
	return sourceLists(
		source,
		model,
		(active) => active.chatOnlyModelIds,
		(entry) => entry.chatOnly,
	);
}

/** True when `model` is chat-only because it cannot call tools, so it can't be changed. */
export function isLockedChatOnlyModel(
	source: ActiveModelSource | undefined,
	model: KiloModelRef | undefined,
): boolean {
	return sourceLists(
		source,
		model,
		(active) => active.lockedChatOnlyModelIds,
		(entry) => entry.lockedChatOnly,
	);
}

type ChatModelSelectionStatus = {
	model: KiloModelRef | undefined;
	setModel: (model: KiloModelRef) => void;
	/** Sticky reasoning effort / OpenCode variant id. */
	effort: string | undefined;
	setEffort: (effort: string) => void;
	/**
	 * Last known display name / effort options for optimistic first paint
	 * before `provider.list` resolves.
	 */
	name: string | undefined;
	efforts: readonly ModelSelectorEffortOption[] | undefined;
	catalog: KiloModelCatalog | undefined;
	isCatalogPending: boolean;
	/** True when `model` came from an explicit selection in this window rather than hydration/defaults. */
	isUserSelection?: boolean;
	/** The chat's model is unknown until its Kilo session is read. */
	isSelectionPending?: boolean;
	isCatalogError: boolean;
	/** True while `provider.list` is in flight, including refetches. */
	isCatalogFetching?: boolean;
	/** Reads kilo.core's models again, e.g. after AI Providers (kilo.core) changed it. */
	refreshCatalog?: () => void;
	modelSource?: ActiveModelSource | undefined;
};

const ChatModelSelectionContext = createContext<ChatModelSelectionStatus | null>(null);

export function ChatModelSelectionProvider({
	value,
	children,
}: {
	value: ChatModelSelectionStatus;
	children: ReactNode;
}) {
	return (
		<ChatModelSelectionContext.Provider value={value}>
			{children}
		</ChatModelSelectionContext.Provider>
	);
}

export function useChatModelSelection(): ChatModelSelectionStatus {
	const status = useContext(ChatModelSelectionContext);
	if (!status) {
		throw new Error("useChatModelSelection requires ChatModelSelectionProvider");
	}
	return status;
}

/** The pane's model selection; null outside an agent pane's composer. */
export function useOptionalChatModelSelection(): ChatModelSelectionStatus | null {
	return useContext(ChatModelSelectionContext);
}
