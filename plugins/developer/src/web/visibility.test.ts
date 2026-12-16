import { describe, expect, it } from "vitest";

import {
	DIAGNOSTICS_VISIBLE_STORAGE_KEY,
	DiagnosticsVisibility,
	type VisibilityStorage,
} from "./visibility";

function memoryStorage(initial: Record<string, string> = {}): VisibilityStorage {
	const data = new Map(Object.entries(initial));
	return {
		getItem: (key) => data.get(key) ?? null,
		setItem: (key, value) => void data.set(key, value),
		removeItem: (key) => void data.delete(key),
	};
}

describe("DiagnosticsVisibility", () => {
	it("defaults to hidden when nothing is stored", () => {
		const visibility = new DiagnosticsVisibility(() => memoryStorage());

		expect(visibility.current).toBe(false);
		expect(visibility.load()).toBe(false);
		expect(visibility.current).toBe(false);
	});

	it("loads a previously enabled preference from storage", () => {
		const storage = memoryStorage({ [DIAGNOSTICS_VISIBLE_STORAGE_KEY]: "true" });
		const visibility = new DiagnosticsVisibility(() => storage);

		expect(visibility.load()).toBe(true);
		expect(visibility.current).toBe(true);
	});

	it("persists changes and notifies listeners only when the value changes", () => {
		const storage = memoryStorage();
		const visibility = new DiagnosticsVisibility(() => storage);
		const seen: boolean[] = [];
		const stop = visibility.subscribe(() => void seen.push(visibility.current));

		visibility.set(false);
		visibility.set(true);
		visibility.set(true);
		expect(storage.getItem(DIAGNOSTICS_VISIBLE_STORAGE_KEY)).toBe("true");

		visibility.set(false);
		expect(storage.getItem(DIAGNOSTICS_VISIBLE_STORAGE_KEY)).toBeNull();

		stop();
		visibility.set(true);

		expect(seen).toEqual([true, false]);
		expect(visibility.current).toBe(true);
	});

	it("falls back to hidden when storage is unavailable or throws", () => {
		const broken: VisibilityStorage = {
			getItem: () => {
				throw new Error("denied");
			},
			setItem: () => {
				throw new Error("denied");
			},
			removeItem: () => {
				throw new Error("denied");
			},
		};
		const visibility = new DiagnosticsVisibility(() => broken);

		expect(visibility.load()).toBe(false);
		expect(() => visibility.set(true)).not.toThrow();
		expect(visibility.current).toBe(true);
	});
});
