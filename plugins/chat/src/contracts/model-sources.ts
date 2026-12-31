import type { ComponentType, ReactNode } from "react";
import { z } from "zod";

import { defineExtensionPoint, implementation } from "@kilo-desktop/kernel";

import type { ComposerContext } from "./composer";

/** Where a model source's server is, as the model picker shows it. */
export type ModelSourceStatus =
	| { readonly status: "idle" }
	| { readonly status: "preparing-runtime" }
	| { readonly status: "starting" }
	| { readonly status: "ready"; readonly loadedModelId?: string }
	| { readonly status: "loading-model"; readonly modelId: string }
	| { readonly status: "error"; readonly message: string };

export interface ModelSourceFact {
	readonly label: string;
	readonly value: string;
}

export interface ModelSourceQuantizationDownload {
	readonly phase: "queued" | "downloading" | "verifying";
	readonly downloadedBytes: number;
	readonly totalBytes: number | null;
}

export interface ModelSourceQuantization {
	readonly id: string;
	readonly label: string;
	readonly sizeBytes: number;
	readonly recommended?: boolean;
	/** The `modelId` under `aiProviderId` this quantization maps to. */
	readonly targetModelId: string;
	/** Present when this quantization is already installed locally. */
	readonly installedModelId?: string;
	/**
	 * The `modelId` this quantization had while it was downloading. A composer
	 * that selected it then now means `installedModelId`.
	 */
	readonly pendingModelId?: string;
	/** Present while this quantization is queued, downloading, or verifying. */
	readonly download?: ModelSourceQuantizationDownload;
}

export interface ModelSourceCatalogBadge {
	readonly title: string;
	readonly icon?: string;
}

export interface ModelSourceCatalogModel {
	readonly id: string;
	readonly name: string;
	readonly description?: string;
	readonly subtitle?: string;
	/** Display name of the catalog provider (e.g. `"NVIDIA"`, `"Anaconda"`). */
	readonly sourceTitle?: string;
	/** Provider icon id for the catalog source (e.g. `"nvidia"`, `"anaconda"`). */
	readonly sourceIcon?: string;
	readonly facts?: readonly ModelSourceFact[];
	readonly attachments?: boolean;
	readonly reasoning?: boolean;
	readonly chatOnly?: boolean;
	readonly lockedChatOnly?: boolean;
	readonly recommendedIndex?: number;
	readonly defaultQuantizationId: string;
	readonly quantizations: readonly ModelSourceQuantization[];
}

export interface ModelSourceCatalogNotice {
	readonly id: string;
	readonly title: string;
	readonly description: string;
	readonly actionLabel: string;
	readonly busy?: boolean;
	readonly onAction: () => void;
}

/** What a model source reports to the composer. */
export interface ModelSourceState {
	/** Null until known. */
	readonly status: ModelSourceStatus | null;
	/** Models the source has installed (the provider may not list them yet). */
	readonly modelIds: readonly string[];
	/** True until `modelIds` is known. */
	readonly pending: boolean;
	/**
	 * Models that get no tools or Kilo instructions: they cannot edit files or
	 * run commands. The composer marks the model chip when one is selected.
	 */
	readonly chatOnlyModelIds?: readonly string[];
	/**
	 * The chat-only models that cannot call tools at all, so their coding tools
	 * cannot be turned on: the composer offers no "Turn on coding tools" link.
	 */
	readonly lockedChatOnlyModelIds?: readonly string[];
	/** Downloadable catalog models exposed in the model picker when available. */
	readonly catalogModels?: readonly ModelSourceCatalogModel[];
	/** Catalog source badges for already-installed models, keyed by `modelId`. */
	readonly modelBadges?: Readonly<Record<string, ModelSourceCatalogBadge>>;
	/** True while downloadable catalog models are loading for the first time. */
	readonly catalogLoading?: boolean;
	/** Notices shown in the source's rail (e.g. sign in to browse a catalog). */
	readonly catalogNotices?: readonly ModelSourceCatalogNotice[];
}

/**
 * Props of a source's `State` component: it reads the source's live state
 * with hooks and returns `children(state)`.
 */
export interface ModelSourceStateProps {
	readonly children: (state: ModelSourceState) => ReactNode;
}

export interface ModelSourcePrepareOptions {
	readonly signal?: AbortSignal;
}

/**
 * The prefix a model source gives a `modelId` that stands for a catalog
 * quantization still downloading (`prepare` resolves it to an installed id).
 * A prompt addressed to one cannot be sent as it is, so the queue holds it.
 */
export const PENDING_CATALOG_MODEL_PREFIX = "catalog:";

/** True for a model id that only `ModelSource.prepare` can resolve to a real model. */
export function isPendingCatalogModelId(modelId: string): boolean {
	return modelId.startsWith(PENDING_CATALOG_MODEL_PREFIX);
}

export interface ModelSourcePrepareResult {
	/** When an uninstalled catalog token resolves to an installed `modelId`, the installed `modelId` to prompt with. */
	readonly modelId?: string;
}

export interface ModelSourceImplementation {
	/** Rendered in the composer to report the source's live state. */
	readonly State: ComponentType<ModelSourceStateProps>;
	/** Starts the source's server (choosing its rail in the model picker does this). */
	readonly start?: () => Promise<void>;
	/** Loads (and if needed, finishes downloading) a model before a prompt that uses it is sent. */
	readonly prepare?: (
		modelId: string,
		options?: ModelSourcePrepareOptions,
	) => Promise<ModelSourcePrepareResult | void>;
	/**
	 * Starts downloading (or selects) a catalog quantization from a composer,
	 * returning the `modelId` under `aiProviderId` to select in that composer.
	 */
	readonly selectCatalogQuantization?: (
		catalogModelId: string,
		quantizationId: string,
		context: ComposerContext,
	) => Promise<{ readonly modelId: string }>;
	/**
	 * Opens the settings of one model, at its coding tools when it is chat-only
	 * (the composer's "Turn on coding tools" link). Without it the composer
	 * opens `settingsSection`.
	 */
	readonly openModelSettings?: (modelId: string) => Promise<void>;
}

/**
 * A model provider that runs on this device (the Local Model Server): its
 * rail in the composer's model picker (shown even before Kilo lists the
 * provider, with an empty state that opens `settingsSection`), starting its
 * server when the rail is chosen, and loading a model before a prompt for
 * `aiProviderId` is sent.
 */
export const ModelSource = defineExtensionPoint({
	id: "kilo.chat/model-source",
	kind: "additive",
	description: "A local model provider: its model picker rail and model loading before prompts.",
	metadata: z.object({
		/** The AI provider's id in Kilo's config. */
		aiProviderId: z.string().min(1),
		/** The rail's label. */
		title: z.string().min(1),
		/** The settings section where its models are managed. */
		settingsSection: z.string().min(1).optional(),
	}),
	implementation: implementation<ModelSourceImplementation>("renderer"),
});
