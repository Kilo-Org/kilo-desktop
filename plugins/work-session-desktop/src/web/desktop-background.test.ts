import { describe, expect, it, vi } from "vitest";

import {
	DESKTOP_BACKGROUND_STORAGE_KEY,
	DesktopBackgroundPreference,
	type BackgroundStorage,
} from "./desktop-background";

function memoryStorage(initial?: string): BackgroundStorage {
	const values = new Map<string, string>();
	if (initial !== undefined) values.set(DESKTOP_BACKGROUND_STORAGE_KEY, initial);
	return {
		getItem: (key) => values.get(key) ?? null,
		setItem: (key, value) => void values.set(key, value),
	};
}

describe("DesktopBackgroundPreference", () => {
	it("starts with dots when nothing is saved", () => {
		expect(new DesktopBackgroundPreference(() => memoryStorage()).current).toBe("dots");
	});

	it("remembers the choice for the next launch", () => {
		const storage = memoryStorage();
		new DesktopBackgroundPreference(() => storage).set("horizon");
		expect(new DesktopBackgroundPreference(() => storage).current).toBe("horizon");
	});

	it("falls back to dots when the saved value is unknown", () => {
		expect(new DesktopBackgroundPreference(() => memoryStorage("lava-lamp")).current).toBe("dots");
	});

	it("notifies subscribers of changes until they unsubscribe", () => {
		const preference = new DesktopBackgroundPreference(() => memoryStorage());
		const listener = vi.fn();
		const unsubscribe = preference.subscribe(listener);
		preference.set("aurora");
		preference.set("aurora");
		expect(listener).toHaveBeenCalledTimes(1);
		unsubscribe();
		preference.set("dots");
		expect(listener).toHaveBeenCalledTimes(1);
	});

	it("still switches when storage is unavailable", () => {
		const preference = new DesktopBackgroundPreference(() => {
			throw new Error("storage denied");
		});
		expect(preference.current).toBe("dots");
		preference.set("aurora");
		expect(preference.current).toBe("aurora");
	});
});
