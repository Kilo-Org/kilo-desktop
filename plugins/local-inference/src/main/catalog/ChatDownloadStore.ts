import type { KvStore } from "@kilo-desktop/kernel";

import {
	chatDownloadRecordSchema,
	type AttachDownloadToChatInput,
	type ChatDownloadRecord,
	type LocalModel,
	type ModelDownload,
} from "../../contracts/index";

/**
 * Owns persisted per-chat download timeline records (`ModelServer.chatDownloads`)
 * so a download initiated from a chat (or migrated from the New Session page)
 * stays visible in that chat's transcript across model switches, session
 * changes, and app restarts.
 *
 * Ownership & invariants:
 * - In-memory `records` update on every `ModelDownloadManager` tick (`5%`, `6%`…)
 *   for live UI rendering, while `kv` writes happen only on `attach`,
 *   `reconcileOnBoot`, and status transitions (`downloading` → `verifying` →
 *   `completed` / `cancelled` / `failed`) to avoid disk churn.
 * - `attach` is idempotent for an already-active (`downloading` / `verifying`)
 *   record of the same `(chatId, source, modelId, quantizationId)` or matching
 *   `(chatId, startedAt, modelId, quantizationId)`. Retrying after a terminal
 *   `cancelled` / `failed` run appends a new chronological entry.
 * - On boot (`reconcileOnBoot`), interrupted `downloading` / `verifying`
 *   records from a prior process session settle to `completed` when the
 *   quantization is already installed in `LocalModels`, otherwise `cancelled`.
 */

const MAX_PERSISTED_RECORDS = 200;

export type PersistedChatDownloads = {
	records: ChatDownloadRecord[];
};

function isInFlight(status: ChatDownloadRecord["status"]): boolean {
	return status === "downloading" || status === "verifying";
}

function matchesDownload(
	record: ChatDownloadRecord,
	download: ModelDownload,
	defaultSource: string | undefined,
): boolean {
	return (
		record.modelId === download.modelId &&
		record.quantizationId === download.quantizationId &&
		(record.source ?? defaultSource) === (download.source ?? defaultSource)
	);
}

function applyDownload(record: ChatDownloadRecord, download: ModelDownload): ChatDownloadRecord {
	const { error: _prevError, localModelId: _prevLocalId, ...base } = record;
	return {
		...base,
		status: download.status,
		percentage: download.percentage,
		transferredBytes: download.transferredBytes,
		totalBytes: download.totalBytes,
		...(download.localModelId ? { localModelId: download.localModelId } : {}),
		...(download.error ? { error: download.error } : {}),
	};
}

export class ChatDownloadStore {
	readonly #kv: KvStore<PersistedChatDownloads>;
	readonly #now: () => number;
	#records: ChatDownloadRecord[];

	constructor(kv: KvStore<PersistedChatDownloads>, now: () => number = Date.now) {
		this.#kv = kv;
		this.#now = now;
		this.#records = this.#load();
	}

	list(): readonly ChatDownloadRecord[] {
		return this.#records;
	}

	attach(
		input: AttachDownloadToChatInput,
		downloads: readonly ModelDownload[],
		defaultSource?: string,
	): ChatDownloadRecord {
		const targetSource = input.source ?? defaultSource;
		const matchingDownload = downloads.find(
			(download) =>
				download.modelId === input.modelId &&
				download.quantizationId === input.quantizationId &&
				(download.source ?? defaultSource) === targetSource,
		);
		const existingIndex = this.#records.findIndex(
			(record) =>
				record.chatId === input.chatId &&
				record.modelId === input.modelId &&
				record.quantizationId === input.quantizationId &&
				(record.source ?? defaultSource) === targetSource &&
				(isInFlight(record.status) || record.startedAt === input.startedAt),
		);

		const base: ChatDownloadRecord =
			existingIndex >= 0
				? {
						...this.#records[existingIndex]!,
						label: input.label,
						...(input.sourceTitle ? { sourceTitle: input.sourceTitle } : {}),
						...(input.sourceIcon ? { sourceIcon: input.sourceIcon } : {}),
					}
				: {
						id: crypto.randomUUID(),
						chatId: input.chatId,
						...(targetSource ? { source: targetSource } : {}),
						...(input.sourceTitle ? { sourceTitle: input.sourceTitle } : {}),
						...(input.sourceIcon ? { sourceIcon: input.sourceIcon } : {}),
						modelId: input.modelId,
						quantizationId: input.quantizationId,
						label: input.label,
						startedAt: input.startedAt || this.#now(),
						status: "downloading",
						percentage: 0,
						transferredBytes: 0,
					};

		const updated = matchingDownload ? applyDownload(base, matchingDownload) : base;
		if (existingIndex >= 0) {
			this.#records = [
				...this.#records.slice(0, existingIndex),
				updated,
				...this.#records.slice(existingIndex + 1),
			];
		} else {
			this.#records = [...this.#records, updated].slice(-MAX_PERSISTED_RECORDS);
		}
		this.#persist();
		return updated;
	}

	syncDownloads(downloads: readonly ModelDownload[], defaultSource?: string): boolean {
		let changed = false;
		let persistNeeded = false;
		const next = this.#records.map((record) => {
			if (!isInFlight(record.status)) return record;
			const download = downloads.find((candidate) =>
				matchesDownload(record, candidate, defaultSource),
			);
			if (!download) return record;
			const applied = applyDownload(record, download);
			if (
				applied.status === record.status &&
				applied.percentage === record.percentage &&
				applied.transferredBytes === record.transferredBytes &&
				applied.totalBytes === record.totalBytes &&
				applied.localModelId === record.localModelId &&
				applied.error === record.error
			) {
				return record;
			}
			changed = true;
			if (applied.status !== record.status) persistNeeded = true;
			return applied;
		});
		if (!changed) return false;
		this.#records = next;
		if (persistNeeded) this.#persist();
		return true;
	}

	reconcileOnBoot(installedModels: readonly LocalModel[], defaultSource?: string): void {
		let changed = false;
		this.#records = this.#records.map((record) => {
			if (!isInFlight(record.status)) return record;
			changed = true;
			const installed = installedModels.find(
				(model) =>
					model.available &&
					model.catalog?.modelId === record.modelId &&
					model.catalog?.quantizationId === record.quantizationId &&
					(model.catalog.source ?? defaultSource) === (record.source ?? defaultSource),
			);
			if (installed) {
				return {
					...record,
					status: "completed" as const,
					percentage: 100,
					localModelId: installed.id,
				};
			}
			return {
				...record,
				status: "cancelled" as const,
			};
		});
		if (changed) this.#persist();
	}

	#load(): ChatDownloadRecord[] {
		const raw = this.#kv.snapshot().records;
		if (!Array.isArray(raw)) return [];
		const valid: ChatDownloadRecord[] = [];
		for (const item of raw) {
			const parsed = chatDownloadRecordSchema.safeParse(item);
			if (parsed.success) valid.push(parsed.data);
		}
		return valid.slice(-MAX_PERSISTED_RECORDS);
	}

	#persist(): void {
		this.#kv.set({ records: this.#records });
	}
}
