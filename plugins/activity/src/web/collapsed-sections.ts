import { useState } from "react";

import type { Section } from "./items";

const STORAGE_KEY = "kilo.activity.collapsed-sections";

function readCollapsed(): ReadonlySet<unknown> {
	try {
		const stored: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "[]");
		return new Set(Array.isArray(stored) ? stored : []);
	} catch {
		return new Set();
	}
}

function writeCollapsed(collapsed: ReadonlySet<unknown>) {
	try {
		localStorage.setItem(STORAGE_KEY, JSON.stringify([...collapsed]));
	} catch {
		// Without storage, sections still collapse until Activity closes.
	}
}

/** The sections the person collapsed, on this device and across launches. */
export function useCollapsedSections() {
	const [collapsed, setCollapsed] = useState(readCollapsed);
	const toggle = (section: Section) => {
		const next = new Set(collapsed);
		if (!next.delete(section)) next.add(section);
		setCollapsed(next);
		writeCollapsed(next);
	};
	return { isCollapsed: (section: Section) => collapsed.has(section), toggle };
}
