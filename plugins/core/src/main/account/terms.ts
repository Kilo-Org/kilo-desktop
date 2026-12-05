import { createHash } from "node:crypto";

import type { KvStore } from "@kilo-desktop/kernel";

export interface PersistedTerms extends Record<string, unknown> {
	version: string | null;
	acceptedAt: number | null;
	/** SHA-256 hashes of the accounts the acceptance was reported for; never emails. */
	linkedAccounts: string[];
}

export type TermsStorage = Pick<KvStore<PersistedTerms>, "snapshot" | "set">;

const EMPTY: PersistedTerms = { version: null, acceptedAt: null, linkedAccounts: [] };

export function inMemoryTerms(initial: PersistedTerms): TermsStorage {
	let value = initial;
	return {
		snapshot: () => value,
		set: (patch) => (value = { ...value, ...patch }),
	};
}

/**
 * An opaque key for an account, so its acceptance is reported once without
 * storing who it is. Origin hashed `userId || email.toLowerCase()`, and its
 * session (built from the Kilo profile) never carried a userId.
 */
export function accountHash(email: string): string {
	return createHash("sha256").update(`kilo-terms:${email.toLowerCase()}`).digest("hex");
}

/**
 * Local record of the terms of service being accepted. Re-accepting the same
 * version keeps the first acceptance time (the first acceptance is the
 * record); a new version starts afresh, with no linked accounts, so it is
 * accepted and reported again.
 */
export class TermsRecord {
	readonly #store: TermsStorage;
	readonly #now: () => number;

	constructor(store: TermsStorage, now: () => number) {
		this.#store = store;
		this.#now = now;
	}

	static empty(): PersistedTerms {
		return { ...EMPTY, linkedAccounts: [] };
	}

	acceptedAt(version: string): number | null {
		const saved = this.#store.snapshot();
		return saved.version === version && typeof saved.acceptedAt === "number"
			? saved.acceptedAt
			: null;
	}

	/** Records acceptance; true when this is the first acceptance of `version`. */
	accept(version: string): boolean {
		if (this.acceptedAt(version) !== null) return false;
		this.#store.set({ version, acceptedAt: this.#now(), linkedAccounts: [] });
		return true;
	}

	/** Marks the acceptance as reported for an account; true the first time. */
	link(accountKey: string): boolean {
		const saved = this.#store.snapshot();
		const linked = Array.isArray(saved.linkedAccounts) ? saved.linkedAccounts : [];
		if (linked.includes(accountKey)) return false;
		this.#store.set({ linkedAccounts: [...linked, accountKey] });
		return true;
	}
}
