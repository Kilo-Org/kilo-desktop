import { describe, expect, it } from "vitest";

import {
	addPane,
	createLayout,
	descriptor,
	flattenPanes,
	serializeLayout,
} from "@kilo-desktop/pane-layout";

import {
	EMPTY_WORK_SESSION_PANES,
	type Pane,
	type PaneImplementation,
	type WorkSessionPanes,
} from "../../contracts";
import { paneTitle } from "./pane-title";
import { sessionLayout } from "./session-layout";

const pane = (id: string, title = "Agent"): Pane => ({
	id,
	kind: "test/agent",
	title,
	metadata: {},
	ordinal: 1,
});

const withTitle = (get: (pane: Pane) => string | undefined): PaneImplementation => ({
	component: () => null,
	title: { get, subscribe: () => () => undefined },
});

describe("paneTitle", () => {
	it("returns the trimmed live title when the kind provides one", () => {
		expect(
			paneTitle(
				pane("a"),
				withTitle(() => "  Fix login  "),
			),
		).toBe("Fix login");
	});

	it("falls back to the saved pane.title when the source returns empty, undefined, or throws", () => {
		expect(paneTitle(pane("a", "Agent 2"), undefined)).toBe("Agent 2");
		expect(
			paneTitle(
				pane("a", "Agent 2"),
				withTitle(() => undefined),
			),
		).toBe("Agent 2");
		expect(
			paneTitle(
				pane("a", "Agent 2"),
				withTitle(() => "   "),
			),
		).toBe("Agent 2");
		expect(
			paneTitle(
				pane("a", "Agent 2"),
				withTitle(() => {
					throw new Error("boom");
				}),
			),
		).toBe("Agent 2");
	});
});

describe("sessionLayout with titleOf", () => {
	it("applies resolved titles without mutating the saved pane records", () => {
		let saved = createLayout([descriptor({ id: "a", kind: "agent", title: "Agent" })]);
		saved = addPane(saved, descriptor({ id: "b", kind: "agent", title: "Agent 2" }));
		const panes = [pane("a", "Agent"), pane("b", "Agent 2")];
		const state: WorkSessionPanes = {
			...EMPTY_WORK_SESSION_PANES,
			panes,
			activePaneId: "a",
			layout: serializeLayout(saved),
		};

		const layout = sessionLayout(
			state,
			() => "agent",
			(entry) => (entry.id === "a" ? "Fix login" : "New chat"),
		);

		expect(flattenPanes(layout).map(({ id, title }) => [id, title])).toEqual([
			["a", "Fix login"],
			["b", "New chat"],
		]);
		expect(panes.map((entry) => entry.title)).toEqual(["Agent", "Agent 2"]);
	});
});
