import { KernelError } from "@kilo-desktop/kernel";

import {
	modelCatalogSchema,
	type LocalInferenceHardwareProfile,
	type ModelCatalog,
	type ModelCatalogEntry,
	type ModelCatalogFile,
	type ModelCatalogSource,
} from "../../contracts";
import { evaluateCatalogModel } from "../../shared/catalog/model-compatibility";
import type { CatalogDownloadArtifact, ModelDownloadIdentity } from "./catalog-download";

/** A contributed catalog: its contribution key and implementation. */
export interface CatalogSourceEntry {
	readonly key: string;
	readonly source: ModelCatalogSource;
}

/**
 * Owns the most recent catalog snapshot read from each
 * `kilo.local-inference/model-catalog` contribution, and the translation from
 * a selected model file into a machine-compatible download artifact.
 * Downloads never trust renderer-supplied metadata; every artifact is
 * resolved again against this module's validated snapshot of its catalog.
 * Who may read a catalog (and how) is the contribution's business; it calls
 * back (and the entry calls `invalidate`) when that changes; a read still in
 * flight across an `invalidate` is discarded rather than cached. A request
 * without a `source` means the first (highest-priority) catalog.
 */
export class ModelCatalogService {
	readonly #resolveSource: (key: string | undefined) => CatalogSourceEntry | null;
	readonly #readHardwareProfile: () => Promise<LocalInferenceHardwareProfile>;
	readonly #cachedCatalogs = new Map<string, ModelCatalog>();
	readonly #invalidations = new Map<string, number>();
	#invalidationsOfAll = 0;

	readonly #onRead: (key: string, catalog: ModelCatalog) => void;

	constructor(
		resolveSource: (key: string | undefined) => CatalogSourceEntry | null,
		readHardwareProfile: () => Promise<LocalInferenceHardwareProfile>,
		/** Runs after every successful read, e.g. to save installed models' capabilities. */
		onRead: (key: string, catalog: ModelCatalog) => void = () => {},
	) {
		this.#resolveSource = resolveSource;
		this.#readHardwareProfile = readHardwareProfile;
		this.#onRead = onRead;
	}

	/** Forgets one catalog's snapshot (its account changed), or every snapshot. */
	invalidate(key?: string): void {
		if (key === undefined) {
			this.#cachedCatalogs.clear();
			this.#invalidationsOfAll += 1;
		} else {
			this.#cachedCatalogs.delete(key);
			this.#invalidations.set(key, (this.#invalidations.get(key) ?? 0) + 1);
		}
	}

	/**
	 * A read started before an `invalidate` may have been answered for the
	 * previous account, so it neither replaces the snapshot nor reaches `onRead`
	 * (which would save its stale answers and mark the catalog as checked).
	 */
	async list(sourceKey?: string): Promise<ModelCatalog> {
		const { key, source } = this.#requireSource(sourceKey);
		const generation = this.#generation(key);
		const catalog = modelCatalogSchema.parse(await source.list());
		if (generation === this.#generation(key)) {
			this.#cachedCatalogs.set(key, catalog);
			this.#onRead(key, catalog);
		}
		return catalog;
	}

	#generation(key: string): string {
		return `${this.#invalidationsOfAll}:${this.#invalidations.get(key) ?? 0}`;
	}

	/** A model from the snapshot of a catalog already read, or undefined; never reads it. */
	cachedModel(sourceKey: string | undefined, modelId: string): ModelCatalogEntry | undefined {
		const entry = this.#resolveSource(sourceKey);
		return entry
			? this.#cachedCatalogs.get(entry.key)?.models.find((model) => model.id === modelId)
			: undefined;
	}

	async resolveArtifact(identity: ModelDownloadIdentity): Promise<CatalogDownloadArtifact> {
		const { key } = this.#requireSource(identity.source);
		const find = (catalog: ModelCatalog | undefined) => {
			const model = catalog?.models.find((entry) => entry.id === identity.modelId);
			const quantization = model?.quantizations.find(
				(entry) => entry.id === identity.quantizationId,
			);
			return model && quantization ? { model, quantization } : undefined;
		};
		const resolved = find(this.#cachedCatalogs.get(key)) ?? find(await this.list(key));
		if (!resolved) {
			throw new KernelError("NOT_FOUND", "The selected model quantization is no longer available.");
		}

		const compatibility = evaluateCatalogModel(
			{ ...resolved.model, quantizations: [resolved.quantization] },
			await this.#readHardwareProfile(),
		);
		if (!compatibility) {
			throw new KernelError("BUSINESS", "This model quantization does not fit on this machine.");
		}

		return {
			source: key,
			modelId: resolved.model.id,
			quantizationId: resolved.quantization.id,
			modelName: resolved.model.name,
			publisher: resolved.model.publisher,
			...(resolved.model.capabilities.toolCalling === undefined
				? {}
				: { toolCalling: resolved.model.capabilities.toolCalling }),
			quantization: resolved.quantization.method,
			...(resolved.quantization.fileName ? { fileName: resolved.quantization.fileName } : {}),
			sizeBytes: resolved.quantization.sizeBytes,
			sha256: resolved.quantization.sha256,
			files: resolved.quantization.files ?? [],
		};
	}

	async downloadUrl(
		artifact: CatalogDownloadArtifact,
		signal: AbortSignal,
		file?: ModelCatalogFile,
	): Promise<string> {
		const { key, source } = this.#requireSource(artifact.source);
		const identity = {
			source: key,
			modelId: artifact.modelId,
			quantizationId: artifact.quantizationId,
		};
		return file ? source.downloadUrl(identity, signal, file) : source.downloadUrl(identity, signal);
	}

	#requireSource(key: string | undefined): CatalogSourceEntry {
		const entry = this.#resolveSource(key);
		if (!entry) {
			throw new KernelError(
				"UNAVAILABLE",
				key === undefined ? "No model catalog is available." : "This model catalog is unavailable.",
			);
		}
		return entry;
	}
}
