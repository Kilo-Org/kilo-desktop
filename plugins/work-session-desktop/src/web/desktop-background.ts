import { useSyncExternalStore, type CSSProperties } from "react";

import { DESKTOP_PLUGIN_ID } from "../contracts";

export const DESKTOP_BACKGROUND_STORAGE_KEY = `${DESKTOP_PLUGIN_ID}.background`;

export type BackgroundStorage = Pick<Storage, "getItem" | "setItem">;

interface DesktopBackground {
	readonly title: string;
	readonly style: CSSProperties;
}

/** Set on the desktop surface to the workspace's colour; unset leaves the workspace background neutral. */
export const WORKSPACE_TINT_PROPERTY = "--workspace-tint";

const WORKSPACE_TINT = `var(${WORKSPACE_TINT_PROPERTY}, var(--muted-foreground))`;

/** Drawn from theme variables and the workspace's colour, so every background follows the theme and light/dark mode. */
export const DESKTOP_BACKGROUNDS = {
	dots: {
		title: "Dots",
		style: {
			backgroundImage:
				"radial-gradient(color-mix(in srgb, var(--foreground) 10%, transparent) 1px, transparent 1px)",
			backgroundSize: "20px 20px",
		},
	},
	aurora: {
		title: "Aurora",
		style: {
			backgroundImage: [
				"radial-gradient(ellipse 85% 75% at 12% 8%, color-mix(in srgb, var(--primary) 34%, transparent), transparent 65%)",
				"radial-gradient(ellipse 80% 75% at 92% 95%, color-mix(in srgb, var(--info) 30%, transparent), transparent 62%)",
			].join(", "),
		},
	},
	horizon: {
		title: "Horizon",
		style: {
			backgroundImage:
				"linear-gradient(to bottom, transparent 35%, color-mix(in srgb, var(--primary) 30%, transparent))",
		},
	},
	workspace: {
		title: "Workspace tint",
		style: {
			backgroundImage: [
				`radial-gradient(ellipse 85% 75% at 12% 8%, color-mix(in srgb, ${WORKSPACE_TINT} 12%, transparent), transparent 65%)`,
				`radial-gradient(ellipse 80% 75% at 92% 95%, color-mix(in srgb, ${WORKSPACE_TINT} 24%, transparent), transparent 65%)`,
			].join(", "),
		},
	},
} as const satisfies Record<string, DesktopBackground>;

export type DesktopBackgroundId = keyof typeof DESKTOP_BACKGROUNDS;

export const DESKTOP_BACKGROUND_IDS = Object.keys(DESKTOP_BACKGROUNDS) as DesktopBackgroundId[];

const DEFAULT_BACKGROUND: DesktopBackgroundId = "dots";

function isBackgroundId(value: string | null): value is DesktopBackgroundId {
	return value !== null && Object.hasOwn(DESKTOP_BACKGROUNDS, value);
}

/**
 * The desktop's background, one choice for every work session on this device.
 *
 * Kept in `localStorage` rather than in each session's layout because it is a
 * personal look, not part of an arrangement that templates capture. The
 * in-memory value is authoritative, so switching works without storage.
 */
export class DesktopBackgroundPreference {
	readonly #getStorage: () => BackgroundStorage | undefined;
	readonly #listeners = new Set<() => void>();
	#current: DesktopBackgroundId;

	constructor(getStorage: () => BackgroundStorage | undefined = () => globalThis.localStorage) {
		this.#getStorage = getStorage;
		this.#current = this.#read();
	}

	get current(): DesktopBackgroundId {
		return this.#current;
	}

	set(next: DesktopBackgroundId): void {
		if (next === this.#current) return;
		this.#current = next;
		try {
			this.#getStorage()?.setItem(DESKTOP_BACKGROUND_STORAGE_KEY, next);
		} catch {
			// The choice still applies until the window closes.
		}
		for (const listener of [...this.#listeners]) listener();
	}

	subscribe(listener: () => void): () => void {
		this.#listeners.add(listener);
		return () => this.#listeners.delete(listener);
	}

	#read(): DesktopBackgroundId {
		try {
			const saved = this.#getStorage()?.getItem(DESKTOP_BACKGROUND_STORAGE_KEY) ?? null;
			return isBackgroundId(saved) ? saved : DEFAULT_BACKGROUND;
		} catch {
			return DEFAULT_BACKGROUND;
		}
	}
}

export const desktopBackground = new DesktopBackgroundPreference();

export function useDesktopBackground(): DesktopBackgroundId {
	return useSyncExternalStore(
		(onChange) => desktopBackground.subscribe(onChange),
		() => desktopBackground.current,
	);
}
