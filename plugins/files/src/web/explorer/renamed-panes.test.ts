import { describe, expect, it } from "vitest";

import { FILE_OBJECT_TYPE } from "../../contracts/panes.js";
import { renamedPanes } from "./renamed-panes.js";

const file = (id: string, path: string) => ({ id, object: { type: FILE_OBJECT_TYPE, id: path } });

describe("renamedPanes", () => {
	it("points a pane showing the renamed file at its new path and name", () => {
		expect(
			renamedPanes(
				[file("a", "/app/src/a.ts"), file("b", "/app/src/b.ts")],
				"/app/src/a.ts",
				"/app/src/c.ts",
			),
		).toEqual([
			{ paneId: "a", object: { type: FILE_OBJECT_TYPE, id: "/app/src/c.ts" }, title: "c.ts" },
		]);
	});

	it("moves panes showing files inside a renamed folder, keeping their names", () => {
		expect(
			renamedPanes(
				[file("a", "/app/src/lib/a.ts"), file("b", "/app/src/library.ts"), { id: "chat" }],
				"/app/src/lib",
				"/app/src/core",
			),
		).toEqual([{ paneId: "a", object: { type: FILE_OBJECT_TYPE, id: "/app/src/core/a.ts" } }]);
	});

	it("follows Windows separators", () => {
		expect(
			renamedPanes([file("a", "C:\\app\\lib\\a.ts")], "C:\\app\\lib", "C:\\app\\core"),
		).toEqual([{ paneId: "a", object: { type: FILE_OBJECT_TYPE, id: "C:\\app\\core\\a.ts" } }]);
	});
});
