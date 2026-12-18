import { describe, expect, it, vi } from "vitest";

import {
	CONFIG_EXPLORER_VISIBLE_STORAGE_KEY,
	ConfigExplorerVisibility,
	type VisibilityStorage,
} from "./visibility";

function createMemoryStorage(): VisibilityStorage & { readonly map: Map<string, string> } {
	const map = new Map<string, string>();
	return {
		map,
		getItem: (key) => map.get(key) ?? null,
		setItem: (key, value) => {
			map.set(key, value);
		},
		removeItem: (key) => {
			map.delete(key);
		},
	};
}

describe("ConfigExplorerVisibility", () => {
	it("defaults to hidden, persists toggles in storage, and notifies subscribers on changes", () => {
		const storage = createMemoryStorage();
		const visibility = new ConfigExplorerVisibility(() => storage);
		const listener = vi.fn();
		const unsubscribe = visibility.subscribe(listener);

		expect(visibility.load()).toBe(false);
		expect(listener).not.toHaveBeenCalled();

		visibility.set(true);
		expect(visibility.current).toBe(true);
		expect(storage.map.get(CONFIG_EXPLORER_VISIBLE_STORAGE_KEY)).toBe("true");
		expect(listener).toHaveBeenCalledTimes(1);

		// Setting the same value is a no-op for listeners
		visibility.set(true);
		expect(listener).toHaveBeenCalledTimes(1);

		visibility.set(false);
		expect(visibility.current).toBe(false);
		expect(storage.map.has(CONFIG_EXPLORER_VISIBLE_STORAGE_KEY)).toBe(false);
		expect(listener).toHaveBeenCalledTimes(2);

		unsubscribe();
		visibility.set(true);
		expect(listener).toHaveBeenCalledTimes(2);
	});

	it("degrades gracefully when storage throws", () => {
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
		const visibility = new ConfigExplorerVisibility(() => broken);
		expect(visibility.load()).toBe(false);
		visibility.set(true);
		expect(visibility.current).toBe(true);
	});
});
