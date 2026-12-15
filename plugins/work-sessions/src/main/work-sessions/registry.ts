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

/**
 * Reads persisted work sessions item by item: unknown future `isolation`
 * values are omitted so the session stays accessible, and malformed entries
 * are skipped rather than failing activation.
 */
export function readStoredWorkSessions(
	raw: unknown,
	warn: (message: string) => void = () => {},
): WorkSession[] {
	if (!Array.isArray(raw)) {
		if (raw !== undefined) warn("Ignored malformed work sessions list in storage.");
		return [];
	}
	const workSessions: WorkSession[] = [];
	for (const entry of raw) {
		const parsed = parseStoredWorkSession(entry, warn);
		if (parsed) workSessions.push(parsed);
	}
	return workSessions;
}

function parseStoredWorkSession(
	entry: unknown,
	warn: (message: string) => void,
): WorkSession | null {
	const direct = workSessionSchema.safeParse(entry);
	if (direct.success) return direct.data;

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
			return fallback.data;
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
	#workSessions: WorkSession[];

	constructor(
		store: KvStore<PersistedWorkSessions>,
		provider: DomainObjectProvider<typeof WorkSessions>,
		initial: WorkSession[],
	) {
		this.#store = store;
		this.#provider = provider;
		this.#workSessions = initial;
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
		this.#store.set({ ...patch, workSessions: next });
		this.#workSessions = next;
		this.#provider.setState({ workSessions: next });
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
