import { KernelError, type DomainObjectProvider, type KvStore } from "@kilo-desktop/kernel";

import {
	WORK_SESSION_ISOLATION_KINDS,
	workSessionSchema,
	type WorkSession,
	type WorkSessions,
} from "../../contracts/model";
import type { PersistedWorkSessions } from "../storage/stores";

const KNOWN_ISOLATIONS: ReadonlySet<string> = new Set(WORK_SESSION_ISOLATION_KINDS);

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

export interface StoredWorkSessions {
	readonly workSessions: WorkSession[];
	/**
	 * Raw persisted records keyed by id so future fields and unknown
	 * `isolation` values survive writes (such as automatic `followChats`
	 * `updatedAt` syncs) and restarts.
	 */
	readonly rawById: Map<string, unknown>;
	/**
	 * Sessions whose persisted `isolation` was an unknown future kind and had
	 * to be omitted in memory; kept so `followChats` does not mistake them for
	 * chat-adopted sessions and overwrite their `directory` and `branch`, and
	 * so `save()` re-attaches the raw `isolation` value on disk.
	 */
	readonly unknownIsolationById: Map<string, unknown>;
}

/**
 * Reads persisted work sessions item by item: unknown future `isolation`
 * values are omitted so the session stays accessible, and malformed entries
 * are skipped rather than failing activation.
 */
export function readStoredWorkSessions(
	raw: unknown,
	warn: (message: string) => void = () => {},
): StoredWorkSessions {
	if (!Array.isArray(raw)) {
		if (raw !== undefined) warn("Ignored malformed work sessions list in storage.");
		return { workSessions: [], rawById: new Map(), unknownIsolationById: new Map() };
	}
	const workSessions: WorkSession[] = [];
	const rawById = new Map<string, unknown>();
	const unknownIsolationById = new Map<string, unknown>();
	for (const entry of raw) {
		const parsed = parseStoredWorkSession(entry, warn);
		if (!parsed) continue;
		workSessions.push(parsed.workSession);
		rawById.set(parsed.workSession.id, entry);
		if (parsed.unknownIsolation !== undefined) {
			unknownIsolationById.set(parsed.workSession.id, parsed.unknownIsolation);
		}
	}
	return { workSessions, rawById, unknownIsolationById };
}

function parseStoredWorkSession(
	entry: unknown,
	warn: (message: string) => void,
): { readonly workSession: WorkSession; readonly unknownIsolation?: unknown } | null {
	const direct = workSessionSchema.safeParse(entry);
	if (direct.success) return { workSession: direct.data };

	if (
		isRecord(entry) &&
		entry.isolation !== undefined &&
		(typeof entry.isolation !== "string" || !KNOWN_ISOLATIONS.has(entry.isolation))
	) {
		const { isolation: unknownIsolation, ...rest } = entry;
		const fallback = workSessionSchema.safeParse(rest);
		if (fallback.success) {
			warn(
				`Work session "${fallback.data.id}" has unknown isolation ${JSON.stringify(unknownIsolation)}; omitting isolation.`,
			);
			return { workSession: fallback.data, unknownIsolation };
		}
	}

	warn("Skipped invalid work session entry in storage.");
	return null;
}

/**
 * The work sessions as one persisted list, mirrored into the
 * `kilo.work-sessions/work-sessions` domain object. Every write goes through
 * here, so the kv value, the domain object's state and its events never
 * disagree: a change is saved, published, then announced.
 */
export class WorkSessionRegistry {
	readonly #store: KvStore<PersistedWorkSessions>;
	readonly #provider: DomainObjectProvider<typeof WorkSessions>;
	#rawById: Map<string, unknown>;
	#unknownIsolationById: Map<string, unknown>;
	#workSessions: WorkSession[];

	constructor(
		store: KvStore<PersistedWorkSessions>,
		provider: DomainObjectProvider<typeof WorkSessions>,
		initial: StoredWorkSessions,
	) {
		this.#store = store;
		this.#provider = provider;
		this.#workSessions = initial.workSessions;
		this.#rawById = initial.rawById;
		this.#unknownIsolationById = initial.unknownIsolationById;
	}

	hasUnknownIsolation(id: string): boolean {
		return this.#unknownIsolationById.has(id);
	}

	list(): WorkSession[] {
		return this.#workSessions;
	}

	find(id: string): WorkSession | undefined {
		return this.#workSessions.find((workSession) => workSession.id === id);
	}

	holding(chatId: string): WorkSession | undefined {
		return this.#workSessions.find((workSession) => workSession.chatIds.includes(chatId));
	}

	persisted(): PersistedWorkSessions {
		return { ...this.#store.snapshot(), workSessions: this.#workSessions };
	}

	save(next: WorkSession[], patch: Partial<PersistedWorkSessions> = {}): void {
		const nextIds = new Set(next.map((workSession) => workSession.id));
		const nextRaw = new Map(this.#rawById);
		const nextUnknownIsolation = new Map(this.#unknownIsolationById);
		for (const id of nextRaw.keys()) {
			if (!nextIds.has(id)) nextRaw.delete(id);
		}
		for (const id of nextUnknownIsolation.keys()) {
			if (!nextIds.has(id)) nextUnknownIsolation.delete(id);
		}
		const persistedList = next.map((workSession) => {
			const raw = nextRaw.get(workSession.id);
			if (!isRecord(raw)) return workSession;
			const preservedIsolation =
				workSession.isolation === undefined && nextUnknownIsolation.has(workSession.id)
					? { isolation: nextUnknownIsolation.get(workSession.id) }
					: {};
			const merged = { ...raw, ...workSession, ...preservedIsolation };
			nextRaw.set(workSession.id, merged);
			return merged as WorkSession;
		});
		this.#store.set({ ...patch, workSessions: persistedList });
		this.#rawById = nextRaw;
		this.#unknownIsolationById = nextUnknownIsolation;
		this.#workSessions = next;
		this.#provider.setState({ ...this.#provider.state, workSessions: next });
	}

	add(workSession: WorkSession): void {
		this.save([...this.#workSessions, workSession]);
		this.announceCreated(workSession);
	}

	announceCreated(workSession: WorkSession): void {
		this.#provider.emit("created", { workSession });
	}

	change(id: string, patch: Partial<WorkSession>): WorkSession {
		const before = this.find(id);
		if (!before) throw new KernelError("NOT_FOUND", "Session not found.");
		const after = { ...before, ...patch };
		this.save(
			this.#workSessions.map((workSession) => (workSession.id === id ? after : workSession)),
		);
		this.#provider.emit("updated", { before, after });
		return after;
	}

	remove(workSession: WorkSession): void {
		this.save(this.#workSessions.filter((candidate) => candidate.id !== workSession.id));
	}

	announceDeleted(
		workSession: WorkSession,
		options?: { readonly removeCopy?: boolean; readonly keepCopy?: boolean },
	): void {
		this.#provider.emit("deleted", {
			workSession,
			...(options?.removeCopy ? { removeCopy: true } : {}),
			...(options?.keepCopy ? { keepCopy: true } : {}),
		});
	}
}
