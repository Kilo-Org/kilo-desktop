import { useAuiState } from "@assistant-ui/react";
import { useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

import { useDomainObject, useDomainObjectState } from "@kilo-desktop/kernel/web";
import {
	KiloAccount,
	ModelPreferences,
	Models,
	type AccountState,
	type GatewayModelDetails,
	type ModelPreferencesState,
	type ModelsState,
} from "@kilo-desktop/plugin-core/contracts";
import type { ComposerFocus } from "../composer-focus";
import { ComposerContextContext } from "../composer/composer-actions";
import { useChatConnection, useChatSelections } from "../runtime/chat-connection";
import type { PromptModelRef } from "../runtime/prompt-options";
import { findCatalogAgent, type KiloAgentCatalog } from "./agent-catalog";
import { ChatAgentSelectionProvider } from "./ChatAgentSelectionContext";
import { ChatModelSelectionProvider, type ActiveModelSource } from "./ChatModelSelectionContext";
import { KiloSessionSelectionSync } from "./KiloSessionSelectionSync";
import {
	attachGatewayModelDetails,
	buildCatalogFromModels,
	mergeModelSourceCatalog,
	modelRefToId,
	toKiloModelRef,
	toModelRef,
	type CatalogAccount,
	type KiloModelRef,
} from "./model-catalog";
import { resolveModelEffort } from "./model-selector";
import { isUninstalledSourceModel, ModelSourceReader } from "./model-source";
import { KILO_PROVIDER_ID } from "./provider-ids";
import { useAgentSelection } from "./use-agent-selection";
import { useKiloAgentCatalog } from "./use-kilo-agent-catalog";
import { persistedPreferences, usePersistedModelSelection } from "./use-persisted-model-selection";
import { useLatestRef } from "@kilo-desktop/ui/hooks/use-latest-ref";

/** What the pane's next prompt is sent with. */
export interface PromptSelection {
	readonly agent?: string | undefined;
	readonly model?: PromptModelRef | undefined;
	readonly variant?: string | undefined;
	readonly isUninstalledModel?: boolean | undefined;
}

const NO_DETAILS: readonly GatewayModelDetails[] = [];
const selectDetails = (state: ModelsState) => state.gatewayCatalog.details;
const selectModels = (state: ModelsState) => state;
const selectPreferences = (state: ModelPreferencesState) => state;
// What the gateway answers for, from kilo.core's account.
const selectProviderReady = (account: AccountState): CatalogAccount["providerReady"] =>
	account.connection === "pending" ? undefined : account.connection === "connected";
const selectOrganizationId = (account: AccountState) => account.profile?.currentOrgId ?? null;
const selectSignInExpired = (account: AccountState) => account.signInExpired;

/**
 * The picker's catalog from kilo.core's models, with the gateway's details
 * once it lists Kilo models (read in main, refreshed when older than a few
 * minutes). Pending until kilo.core has read the AI providers.
 */
function useModelCatalog() {
	const handle = useDomainObject(Models);
	const models = useDomainObjectState(Models, selectModels);
	const providerReady = useDomainObjectState(KiloAccount, selectProviderReady);
	const organizationId = useDomainObjectState(KiloAccount, selectOrganizationId) ?? null;
	const kiloSignInExpired = useDomainObjectState(KiloAccount, selectSignInExpired) ?? false;
	const details = useDomainObjectState(Models, selectDetails) ?? NO_DETAILS;
	const ready = models?.ready === true;
	const aiProviders = models?.aiProviders;
	const entries = models?.models;
	const defaults = models?.defaults;
	const configuredModel = models?.configuredModel;
	const base =
		ready && aiProviders && entries
			? buildCatalogFromModels(
					{
						aiProviders,
						models: entries,
						defaults: defaults ?? {},
						...(configuredModel ? { configuredModel } : {}),
					},
					{
						...(providerReady === undefined ? {} : { providerReady }),
						organizationId,
						kiloSignInExpired,
					},
				)
			: undefined;
	const hasKiloModels = base?.models.some((model) => model.providerID === KILO_PROVIDER_ID);
	const catalog = attachGatewayModelDetails(base, [...details]);
	useEffect(() => {
		if (hasKiloModels) void handle?.methods.refreshGatewayCatalog(undefined).catch(() => undefined);
	}, [handle, hasKiloModels]);
	const refetch = async () => handle?.methods.refresh(undefined);
	const refresh = () => void refetch().catch(() => undefined);
	return {
		catalog,
		isPending: !ready,
		/** Still the previous account's models, until kilo.core reads them for the new one. */
		isFollowingAccount: models?.followingAccount === true,
		refresh,
		refetch,
	};
}

/**
 * Where Kilo resolves the composer's agents: the chat's folder, else the
 * workspace's primary folder; null (the app's own folder) without either.
 */
function useAgentDirectory(): string | null {
	const context = useContext(ComposerContextContext);
	if (!context) return null;
	const folders = context.workspaceFolders;
	return (
		context.directory ?? (folders.find((folder) => folder.isPrimary) ?? folders[0])?.path ?? null
	);
}

/**
 * The agent pane's agent and model selection, for its pickers and its
 * prompts. A draft starts from the remembered choices (what is picked there
 * is remembered for new chats); a chat follows what Kilo recorded for it
 * until the person picks something else (recorded as recent). The draft's
 * selection carries over to the chat its first send creates.
 */
export function ComposerSelectionProvider({
	draft,
	focus,
	paneId,
	onSelection,
	onPromoteDraftRef,
	children,
}: {
	/**
	 * The thread starts without a chat, so the chat it shows later is the one
	 * its first send created. A thread opening a chat only learns the chat's
	 * id once it loads, which must not count as a send.
	 */
	readonly draft: boolean;
	readonly focus?: ComposerFocus | undefined;
	readonly paneId?: string | undefined;
	readonly onSelection: (selection: PromptSelection) => void;
	readonly onPromoteDraftRef?: { current: ((chatId: string) => void) | null } | undefined;
	readonly children: ReactNode;
}) {
	const modelCatalog = useModelCatalog();
	return (
		<ModelSourceReader onModelsChanged={modelCatalog.refresh}>
			{(source) => (
				<ComposerSelectionWithSource
					draft={draft}
					focus={focus}
					paneId={paneId}
					modelCatalog={modelCatalog}
					source={source}
					onSelection={onSelection}
					onPromoteDraftRef={onPromoteDraftRef}
				>
					{children}
				</ComposerSelectionWithSource>
			)}
		</ModelSourceReader>
	);
}

function ComposerSelectionWithSource({
	draft,
	focus,
	paneId,
	modelCatalog,
	source,
	onSelection,
	onPromoteDraftRef,
	children,
}: {
	readonly draft: boolean;
	readonly focus?: ComposerFocus | undefined;
	readonly paneId?: string | undefined;
	readonly modelCatalog: ReturnType<typeof useModelCatalog>;
	readonly source: ActiveModelSource | undefined;
	readonly onSelection: (selection: PromptSelection) => void;
	readonly onPromoteDraftRef?: { current: ((chatId: string) => void) | null } | undefined;
	readonly children: ReactNode;
}) {
	const composerContext = useContext(ComposerContextContext);
	const workSessionId = composerContext?.workSessionId ?? null;
	const { connection } = useChatConnection();
	const chatId = useAuiState((state) => state.threadListItem.remoteId);
	const agentCatalog = useKiloAgentCatalog(connection, useAgentDirectory());
	const { catalog: baseCatalog } = modelCatalog;
	const catalog = mergeModelSourceCatalog(baseCatalog, source);
	const preferencesHandle = useDomainObject(ModelPreferences);
	const savedPreferences = useDomainObjectState(ModelPreferences, selectPreferences);
	const preferences = savedPreferences ? persistedPreferences(savedPreferences) : undefined;
	const remember = (agent: string, model: KiloModelRef, effort: string | undefined) =>
		void preferencesHandle?.methods
			.remember({
				agent,
				model: toModelRef(model),
				...(effort === undefined ? {} : { variant: effort }),
			})
			.catch(() => undefined);
	const recordRecent = (model: KiloModelRef) =>
		void preferencesHandle?.methods.recordRecent(toModelRef(model)).catch(() => undefined);

	const chats = useChatSelections();
	// Captures whether the pane started as a draft, once: it must not follow `draft` later.
	// react-doctor-disable-next-line react-doctor/no-derived-useState
	const [startedAsDraft] = useState(draft);
	const agentSelection = useAgentSelection(agentCatalog.data, chatId, chats);
	const configuredAgent = findCatalogAgent(agentCatalog.data, agentSelection.agent);
	// Until the agent catalog loads, the selected agent alone still finds the
	// chat's model, which is kept per agent.
	const modelSelection = usePersistedModelSelection(
		catalog,
		chatId,
		configuredAgent
			? {
					agent: configuredAgent.name,
					...(configuredAgent.model ? { model: configuredAgent.model } : {}),
					...(configuredAgent.variant ? { effort: configuredAgent.variant } : {}),
				}
			: agentSelection.agent
				? { agent: agentSelection.agent }
				: undefined,
		preferences,
		remember,
		recordRecent,
		{ chats, startedAsDraft, opensChat: !draft },
	);

	const { promoteDraftAgent } = agentSelection;
	const { promoteDraftModel } = modelSelection;
	const promoteDraftLatest = useLatestRef((nextChatId: string) => {
		promoteDraftAgent(nextChatId);
		promoteDraftModel(nextChatId);
	});
	useLayoutEffect(() => {
		if (!onPromoteDraftRef) return;
		onPromoteDraftRef.current = (nextChatId: string) => promoteDraftLatest.current(nextChatId);
		return () => {
			onPromoteDraftRef.current = null;
		};
	}, [onPromoteDraftRef, promoteDraftLatest]);

	const shownChatId = useRef(chatId);
	useLayoutEffect(() => {
		if (startedAsDraft && !shownChatId.current && chatId) {
			promoteDraftAgent(chatId);
			promoteDraftModel(chatId);
		}
		shownChatId.current = chatId;
	}, [chatId, promoteDraftAgent, promoteDraftModel, startedAsDraft]);

	const { validatedModel, effort } = modelSelection;
	const activeEffort = resolveModelEffort(
		catalog?.models ?? [],
		validatedModel ? modelRefToId(validatedModel) : undefined,
		effort,
	);
	const selectedAgent = agentSelection.agent;
	const uninstalled = isUninstalledSourceModel(source, validatedModel);
	// Before the effect below, so `notifyModelChanged` reads this render's model.
	const latestModel = useLatestRef(modelSelection.model);
	const latestSetModel = useLatestRef(modelSelection.setModel);
	// A layout effect so the selection lands before the parent's passive
	// effects (the first-prompt handover) and any event can send with it.
	// The parent stores the selection in a ref, so reporting it re-renders nothing.
	useLayoutEffect(() => {
		// react-doctor-disable-next-line react-doctor/no-prop-callback-in-effect
		onSelection({
			agent: selectedAgent,
			model: validatedModel,
			variant: activeEffort,
			isUninstalledModel: uninstalled,
		});
		focus?.notifyModelChanged(modelSelection.model);
	}, [
		focus,
		onSelection,
		selectedAgent,
		modelSelection.model,
		validatedModel,
		activeEffort,
		uninstalled,
	]);

	useEffect(() => {
		if (!focus) return;
		return focus.registerModelSelector({
			workSessionId,
			paneId,
			getModel: () => (latestModel.current ? toModelRef(latestModel.current) : null),
			setModel: (next) => latestSetModel.current(toKiloModelRef(next)),
		});
	}, [focus, latestModel, latestSetModel, paneId, workSessionId]);

	const agentValue = {
		agent: agentSelection.agent,
		setAgent: agentSelection.setAgent,
		catalog: agentCatalog.data as KiloAgentCatalog | undefined,
		isCatalogPending: agentCatalog.isPending,
		isCatalogError: agentCatalog.isError,
	};
	const {
		refresh: refreshCatalog,
		refetch: refetchCatalog,
		isPending: isCatalogPending,
		isFollowingAccount,
	} = modelCatalog;
	const modelValue = {
		model: modelSelection.model,
		setModel: modelSelection.setModel,
		effort: modelSelection.effort,
		setEffort: modelSelection.setEffort,
		name: modelSelection.name,
		efforts: modelSelection.efforts,
		catalog,
		isCatalogPending,
		isUserSelection: modelSelection.isUserSelection,
		isSelectionPending: modelSelection.awaitingKilo,
		isCatalogError: false,
		isCatalogFetching: isFollowingAccount,
		refreshCatalog,
	};

	return (
		<ChatAgentSelectionProvider value={agentValue}>
			<ModelSelectionValue value={modelValue} source={source} refreshCatalog={refetchCatalog}>
				<KiloSessionSelectionSync
					hydrateAgent={agentSelection.hydrateThreadAgent}
					hydrateModel={modelSelection.hydrateThreadModel}
					markLoaded={modelSelection.markThreadLoaded}
				/>
				{children}
			</ModelSelectionValue>
		</ChatAgentSelectionProvider>
	);
}

/** The model selection with the window's model source; its start reads the catalog again. */
function ModelSelectionValue({
	value,
	source,
	refreshCatalog,
	children,
}: {
	readonly value: Omit<Parameters<typeof ChatModelSelectionProvider>[0]["value"], "modelSource">;
	readonly source: ActiveModelSource | undefined;
	readonly refreshCatalog: () => Promise<unknown>;
	readonly children: ReactNode;
}) {
	const start = source?.start;
	const modelSource = source && {
		...source,
		start:
			start &&
			(async () => {
				await start();
				await refreshCatalog();
			}),
	};
	const withSource = modelSource ? { ...value, modelSource } : value;
	return <ChatModelSelectionProvider value={withSource}>{children}</ChatModelSelectionProvider>;
}
