import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { useDomainObject, useDomainObjectState } from "@kilo-desktop/kernel/web";
import {
	LocalModels,
	ModelServer,
	type ModelDownload,
	type RecommendedModel,
} from "@kilo-desktop/plugin-local-inference/contracts";

import { NVIDIA_MODEL_CATALOG_SOURCE } from "../../contracts";

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** The NVIDIA catalog's best coding model for this machine; null when none fits. */
export function useRecommendedCodingModel() {
	const server = useDomainObject(ModelServer);
	return useQuery({
		queryKey: ["kilo.nvidia", "recommended-coding-model"],
		queryFn: async (): Promise<RecommendedModel | null> => {
			const { coding } = await server!.methods.recommendedModels({
				source: NVIDIA_MODEL_CATALOG_SOURCE,
			});
			return coding[0] ?? null;
		},
		enabled: server !== null,
		retry: false,
		// The offer must not change under the person while the step is open.
		staleTime: Number.POSITIVE_INFINITY,
	});
}

export type ModelInstallState =
	| { readonly status: "idle"; readonly error: string | null }
	| { readonly status: "starting" }
	| {
			readonly status: "downloading";
			readonly download: ModelDownload;
			readonly error: string | null;
	  }
	| { readonly status: "installed" };

export interface ModelInstall {
	readonly state: ModelInstallState;
	install(): void;
	cancel(): void;
}

function installState(
	installed: boolean,
	download: ModelDownload | undefined,
	starting: boolean,
	requestError: string | null,
): ModelInstallState {
	if (installed) return { status: "installed" };
	switch (download?.status) {
		case "downloading":
		case "verifying":
		case "cancelling":
			return { status: "downloading", download, error: requestError };
		default:
			if (starting) return { status: "starting" };
			return { status: "idle", error: requestError ?? download?.error ?? null };
	}
}

/**
 * Installing one NVIDIA catalog model. The download belongs to
 * kilo.local-inference in main, so it goes on after the step (or the window)
 * is gone; this only starts, cancels and follows it.
 */
export function useModelInstall(recommended: RecommendedModel | null): ModelInstall {
	const server = useDomainObject(ModelServer);
	const [starting, setStarting] = useState(false);
	const [requestError, setRequestError] = useState<string | null>(null);
	const isRecommended = (entry: {
		readonly source?: string | undefined;
		readonly modelId: string;
		readonly quantizationId: string;
	}) =>
		entry.source === NVIDIA_MODEL_CATALOG_SOURCE &&
		entry.modelId === recommended?.model.id &&
		entry.quantizationId === recommended.quantizationId;
	const download = useDomainObjectState(ModelServer, (state) =>
		state.downloads.find(isRecommended),
	);
	const installed = useDomainObjectState(LocalModels, (state) =>
		state.models.some((model) => model.catalog !== undefined && isRecommended(model.catalog)),
	);
	const identity = recommended && {
		source: NVIDIA_MODEL_CATALOG_SOURCE,
		modelId: recommended.model.id,
		quantizationId: recommended.quantizationId,
	};

	const install = async () => {
		if (!server || !identity) return;
		setStarting(true);
		setRequestError(null);
		try {
			await server.methods.startDownload(identity);
		} catch (error) {
			setRequestError(errorText(error));
		}
		setStarting(false);
	};
	const cancel = async () => {
		if (!server || !identity) return;
		setRequestError(null);
		try {
			await server.methods.cancelDownload(identity);
		} catch (error) {
			setRequestError(errorText(error));
		}
	};

	return {
		state: installState(installed === true, download, starting, requestError),
		install: () => void install(),
		cancel: () => void cancel(),
	};
}
