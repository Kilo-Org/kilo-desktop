import { describe, expect, it } from "vitest";

import { FILE_OBJECT_TYPE } from "../../contracts/panes.js";
import { isAtOrUnder, movedPath, panesUnder, renamedPanes } from "./entry-panes.js";

const file = (id: string, path: string) => ({ id, object: { type: FILE_OBJECT_TYPE, id: path } });

describe("isAtOrUnder", () => {
	it("matches the entry itself and what is inside it, not a sibling sharing its prefix", () => {
		expect(isAtOrUnder("/app/lib", "/app/lib")).toBe(true);
		expect(isAtOrUnder("/app/lib/a.ts", "/app/lib")).toBe(true);
		expect(isAtOrUnder("/app/library.ts", "/app/lib")).toBe(false);
		expect(isAtOrUnder("/app", "/app/lib")).toBe(false);
	});

	it("follows Windows separators", () => {
		expect(isAtOrUnder("C:\\app\\lib\\a.ts", "C:\\app\\lib")).toBe(true);
		expect(isAtOrUnder("C:\\app\\library.ts", "C:\\app\\lib")).toBe(false);
	});
});

describe("movedPath", () => {
	it("maps the entry and what is inside it to the new location; null for anything else", () => {
		expect(movedPath("/app/lib", "/app/lib", "/app/core")).toBe("/app/core");
		expect(movedPath("/app/lib/x/a.ts", "/app/lib", "/app/core")).toBe("/app/core/x/a.ts");
		expect(movedPath("/app/library.ts", "/app/lib", "/app/core")).toBeNull();
	});
});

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

describe("panesUnder", () => {
	it("lists the panes showing a trashed file or a file inside a trashed folder", () => {
		expect(
			panesUnder(
				[
					file("a", "/app/lib/a.ts"),
					file("b", "/app/library.ts"),
					file("c", "/app/lib"),
					{ id: "chat" },
				],
				"/app/lib",
			),
		).toEqual(["a", "c"]);
	});
});
