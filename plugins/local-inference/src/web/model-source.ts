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
import { parseLocalInferenceStatus } from "./local-model-loading-copy";

const PENDING: ModelSourceState = { status: null, modelIds: [], pending: true };

const selectStatus = (state: ModelServerState) => state.status;
const selectModelIds = (state: LocalModelsState) =>
	state.models
		.filter((model) => model.available)
		.map((model) => model.id)
		.join("\n");

function LocalModelSourceState({ children }: ModelSourceStateProps) {
	const status = useDomainObjectState(ModelServer, selectStatus);
	const modelIds = useDomainObjectState(LocalModels, selectModelIds);
	if (status === null || status === undefined || modelIds === null || modelIds === undefined) {
		return children(PENDING);
	}
	const contextWindows =
		status.status === "ready" || status.status === "loading-model"
			? status.loadedContextWindows
			: undefined;
	return children({
		status: parseLocalInferenceStatus(status),
		modelIds: modelIds ? modelIds.split("\n") : [],
		...(contextWindows ? { contextWindows } : {}),
		pending: false,
	});
}

/**
 * The Local Model Server in the composer (`kilo.chat/model-source`): its
 * status and installed models for the picker's rail, Start when the rail is
 * chosen, and loading a model before a prompt for it is sent.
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
