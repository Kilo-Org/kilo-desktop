import type { DomainObjectHandle } from "@kilo-desktop/kernel";
import { useDomainObjectState } from "@kilo-desktop/kernel/web";
import type {
	ModelSourceImplementation,
	ModelSourceState,
	ModelSourceStateProps,
} from "@kilo-desktop/plugin-chat/contracts";
import type { Navigation } from "@kilo-desktop/plugin-shell/contracts";

import {
	codingToolsSettingKey,
	LOCAL_MODEL_SERVER_SETTINGS_SECTION,
	LocalModels,
	ModelServer,
	type LocalModelsState,
	type ModelServerState,
} from "../contracts/index";
import { lacksToolCalling } from "../shared/catalog/tool-calling";
import { parseLocalInferenceStatus } from "./local-model-loading-copy";

const PENDING: ModelSourceState = { status: null, modelIds: [], pending: true };

const selectStatus = (state: ModelServerState) => state.status;
const selectModelIds = (state: LocalModelsState) =>
	state.models
		.filter((model) => model.available)
		.map((model) => model.id)
		.join("\n");
// Catalog models that can't call tools never get coding tools (see `lacksToolCalling`).
const selectLockedChatOnlyIds = (state: LocalModelsState) =>
	state.models
		.filter((model) => model.available && lacksToolCalling(model))
		.map((model) => model.id)
		.join("\n");
// The proxy also strips tools and Kilo's instructions when a model turns them off.
const selectChatOnlyIds = (state: LocalModelsState) =>
	state.models
		.filter(
			(model) =>
				model.available &&
				(lacksToolCalling(model) || model.settings?.includeKiloContext === false),
		)
		.map((model) => model.id)
		.join("\n");
const splitIds = (ids: string | null | undefined) => (ids ? ids.split("\n") : []);

function LocalModelSourceState({ children }: ModelSourceStateProps) {
	const status = useDomainObjectState(ModelServer, selectStatus);
	const modelIds = useDomainObjectState(LocalModels, selectModelIds);
	const chatOnlyIds = useDomainObjectState(LocalModels, selectChatOnlyIds);
	const lockedChatOnlyIds = useDomainObjectState(LocalModels, selectLockedChatOnlyIds);
	return children(
		status === null || status === undefined || modelIds === null || modelIds === undefined
			? PENDING
			: {
					status: parseLocalInferenceStatus(status),
					modelIds: splitIds(modelIds),
					pending: false,
					chatOnlyModelIds: splitIds(chatOnlyIds),
					lockedChatOnlyModelIds: splitIds(lockedChatOnlyIds),
				},
	);
}

/**
 * The Local Model Server in the composer (`kilo.chat/model-source`): its
 * status and installed models for the picker's rail (and which of them are
 * chat-only, and why), Start when the rail is chosen, loading a model before a
 * prompt for it is sent, and opening a model's settings at its coding tools.
 */
export function localModelSource(
	server: () => DomainObjectHandle<typeof ModelServer> | null,
	navigation: () => DomainObjectHandle<typeof Navigation> | null,
): ModelSourceImplementation {
	const methods = () => {
		const handle = server();
		if (!handle) throw new Error("The Local Model Server is unavailable.");
		return handle.methods;
	};
	return {
		State: LocalModelSourceState,
		start: async () => {
			await methods().connect(undefined);
		},
		prepare: async (modelId) => {
			await methods().prepare({ modelId });
		},
		openModelSettings: async (modelId) => {
			const handle = navigation();
			if (!handle) throw new Error("Settings are unavailable.");
			await handle.methods.openSettings({
				section: LOCAL_MODEL_SERVER_SETTINGS_SECTION,
				setting: codingToolsSettingKey(modelId),
			});
		},
	};
}
