import type { DomainObjectHandle } from "@kilo-desktop/kernel";
import { useDomainObjectState } from "@kilo-desktop/kernel/web";
import type {
	ModelSourceImplementation,
	ModelSourceState,
	ModelSourceStateProps,
} from "@kilo-desktop/plugin-chat/contracts";

import {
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
const selectChatOnlyIds = (state: LocalModelsState) =>
	state.models
		.filter((model) => model.available && lacksToolCalling(model))
		.map((model) => model.id)
		.join("\n");

const lines = (joined: string) => (joined ? joined.split("\n") : []);

function LocalModelSourceState({ children }: ModelSourceStateProps) {
	const status = useDomainObjectState(ModelServer, selectStatus);
	const modelIds = useDomainObjectState(LocalModels, selectModelIds);
	const chatOnlyIds = useDomainObjectState(LocalModels, selectChatOnlyIds);
	return children(
		status === null || status === undefined || modelIds === null || modelIds === undefined
			? PENDING
			: {
					status: parseLocalInferenceStatus(status),
					modelIds: lines(modelIds),
					pending: false,
					chatOnlyModelIds: lines(chatOnlyIds ?? ""),
				},
	);
}

/**
 * The Local Model Server in the composer (`kilo.chat/model-source`): its
 * status and installed models for the picker's rail (and which of them can't
 * call tools), Start when the rail is chosen, and loading a model before a
 * prompt for it is sent.
 */
export function localModelSource(
	server: () => DomainObjectHandle<typeof ModelServer> | null,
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
	};
}
