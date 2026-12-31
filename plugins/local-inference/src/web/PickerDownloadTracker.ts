import {
	PENDING_CATALOG_MODEL_PREFIX,
	type ComposerContext,
	type DraftChatCreatedEvent,
} from "@kilo-desktop/plugin-chat/contracts";

import type { ModelDownloadIdentity } from "../contracts/index";

/**
 * Tracks catalog downloads initiated from a chat composer's model picker in
 * this window so the composer progress strip appears strictly above the origin
 * chat's composer and completion toasts know the human-readable model label.
 *
 * Ownership & invariants:
 * - Owned per window by `localInferenceWebEntry` and passed to `model-source`,
 *   `composer-banner`, and the window's toast listener; never subscribes on
 *   the root plugin SDK at `register()` time.
 * - Each picker-started download records its origin (`new-session`, a draft
 *   work-session pane, or an existing `chatId`). When `kilo.chat/composer`
 *   emits `"draft-chat-created"`, draft origins migrate in place to the
 *   created `chatId` so the banner stays visible after sending a first prompt.
 * - `notifiedStatus` prevents duplicate completion/failure toasts for the same
 *   download run, and resets if the user starts that quantization again.
 */

export type PickerDownloadOrigin =
	| { readonly kind: "new-session" }
	| { readonly kind: "draft-pane"; readonly workSessionId: string }
	| { readonly kind: "chat"; readonly chatId: string };

export interface TrackedPickerDownload {
	readonly key: string;
	readonly identity: ModelDownloadIdentity;
	readonly label: string;
	readonly sourceTitle?: string;
	readonly sourceIcon?: string;
	readonly startedAt: number;
	readonly origin: PickerDownloadOrigin;
	readonly notifiedStatus?: "completed" | "failed";
}

const PENDING_PREFIX = PENDING_CATALOG_MODEL_PREFIX;

export function pickerDownloadKey(identity: ModelDownloadIdentity, defaultSource?: string): string {
	const source = identity.source ?? defaultSource ?? "";
	return `${source}\u0000${identity.modelId}\u0000${identity.quantizationId}`;
}

export function pendingCatalogModelId(identity: ModelDownloadIdentity): string {
	return [
		PENDING_PREFIX + encodeURIComponent(identity.source ?? ""),
		encodeURIComponent(identity.modelId),
		encodeURIComponent(identity.quantizationId),
	].join(":");
}

export function parsePendingCatalogModelId(modelId: string): ModelDownloadIdentity | null {
	if (!modelId.startsWith(PENDING_PREFIX)) return null;
	const rest = modelId.slice(PENDING_PREFIX.length);
	const parts = rest.split(":");
	if (parts.length !== 3) return null;
	try {
		const source = decodeURIComponent(parts[0]!);
		const parsedModelId = decodeURIComponent(parts[1]!);
		const quantizationId = decodeURIComponent(parts[2]!);
		if (!parsedModelId || !quantizationId) return null;
		return {
			...(source ? { source } : {}),
			modelId: parsedModelId,
			quantizationId,
		};
	} catch {
		return null;
	}
}

function originFromContext(context: ComposerContext): PickerDownloadOrigin {
	if (context.chatId !== null) {
		return { kind: "chat", chatId: context.chatId };
	}
	if (context.workSessionId !== null) {
		return { kind: "draft-pane", workSessionId: context.workSessionId };
	}
	return { kind: "new-session" };
}

function originMatches(origin: PickerDownloadOrigin, context: ComposerContext): boolean {
	if (origin.kind === "chat") {
		return context.chatId === origin.chatId;
	}
	if (origin.kind === "draft-pane") {
		return context.chatId === null && context.workSessionId === origin.workSessionId;
	}
	return context.chatId === null && context.workSessionId === null;
}

export function getTrackedDownload(
	snapshot: ReadonlyMap<string, TrackedPickerDownload>,
	identity: ModelDownloadIdentity,
	defaultSource?: string,
): TrackedPickerDownload | undefined {
	return snapshot.get(pickerDownloadKey(identity, defaultSource));
}

export function matchesTrackedContext(
	snapshot: ReadonlyMap<string, TrackedPickerDownload>,
	identity: ModelDownloadIdentity,
	context: ComposerContext,
	defaultSource?: string,
): boolean {
	const entry = getTrackedDownload(snapshot, identity, defaultSource);
	return entry !== undefined && originMatches(entry.origin, context);
}

export class PickerDownloadTracker {
	readonly #entries = new Map<string, TrackedPickerDownload>();
	readonly #listeners = new Set<() => void>();
	#snapshot: ReadonlyMap<string, TrackedPickerDownload> = new Map();

	readonly subscribe = (listener: () => void): (() => void) => {
		this.#listeners.add(listener);
		return () => {
			this.#listeners.delete(listener);
		};
	};

	readonly getSnapshot = (): ReadonlyMap<string, TrackedPickerDownload> => this.#snapshot;

	recordSelection(
		identity: ModelDownloadIdentity,
		label: string,
		context: ComposerContext,
		defaultSource?: string,
		meta?: {
			readonly sourceTitle?: string;
			readonly sourceIcon?: string;
			readonly startedAt?: number;
		},
	): TrackedPickerDownload {
		const key = pickerDownloadKey(identity, defaultSource);
		const record: TrackedPickerDownload = {
			key,
			identity,
			label,
			...(meta?.sourceTitle ? { sourceTitle: meta.sourceTitle } : {}),
			...(meta?.sourceIcon ? { sourceIcon: meta.sourceIcon } : {}),
			startedAt: meta?.startedAt ?? Date.now(),
			origin: originFromContext(context),
		};
		this.#entries.set(key, record);
		this.#notify();
		return record;
	}

	get(identity: ModelDownloadIdentity, defaultSource?: string): TrackedPickerDownload | undefined {
		return this.#entries.get(pickerDownloadKey(identity, defaultSource));
	}

	list(): readonly TrackedPickerDownload[] {
		return [...this.#entries.values()];
	}

	matchesContext(
		identity: ModelDownloadIdentity,
		context: ComposerContext,
		defaultSource?: string,
	): boolean {
		const entry = this.get(identity, defaultSource);
		return entry !== undefined && originMatches(entry.origin, context);
	}

	markNotified(
		identity: ModelDownloadIdentity,
		status: "completed" | "failed",
		defaultSource?: string,
	): void {
		const key = pickerDownloadKey(identity, defaultSource);
		const existing = this.#entries.get(key);
		if (!existing || existing.notifiedStatus === status) return;
		this.#entries.set(key, { ...existing, notifiedStatus: status });
		this.#notify();
	}

	upgradeDraftOrigin(event: DraftChatCreatedEvent): readonly TrackedPickerDownload[] {
		const upgraded: TrackedPickerDownload[] = [];
		for (const [key, entry] of this.#entries) {
			if (event.fromNewSession && entry.origin.kind === "new-session") {
				const next: TrackedPickerDownload = {
					...entry,
					origin: { kind: "chat", chatId: event.chatId },
				};
				this.#entries.set(key, next);
				upgraded.push(next);
			} else if (
				!event.fromNewSession &&
				entry.origin.kind === "draft-pane" &&
				entry.origin.workSessionId === event.workSessionId
			) {
				const next: TrackedPickerDownload = {
					...entry,
					origin: { kind: "chat", chatId: event.chatId },
				};
				this.#entries.set(key, next);
				upgraded.push(next);
			}
		}
		if (upgraded.length > 0) this.#notify();
		return upgraded;
	}

	#notify(): void {
		this.#snapshot = new Map(this.#entries);
		for (const listener of [...this.#listeners]) listener();
	}
}
