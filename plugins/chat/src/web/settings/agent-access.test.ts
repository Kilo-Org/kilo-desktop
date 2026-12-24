import { describe, expect, it } from "vitest";

import { accessOf, parsePaths, permissionFor } from "./agent-access";

const rule = (permission: string, pattern: string, action: "allow" | "deny" | "ask") => ({
	permission,
	pattern,
	action,
});

describe("what an agent can do", () => {
	it("writes each choice as Kilo permission rules", () => {
		expect(permissionFor("read-only", [])).toEqual({ edit: "deny", bash: "ask" });
		expect(permissionFor("some-paths", ["plans/**", "docs/*.md"])).toEqual({
			edit: { "*": "deny", "plans/**": "allow", "docs/*.md": "allow" },
			bash: "ask",
		});
		expect(permissionFor("full", [])).toEqual({ edit: "allow", bash: "allow" });
	});

	it("reads the choice back from the rules Kilo lists, where later rules win", () => {
		const defaults = [rule("*", "*", "allow"), rule("edit", "*", "ask")];

		expect(accessOf([...defaults, rule("edit", "*", "deny")])).toEqual({
			access: "read-only",
			paths: [],
		});
		expect(
			accessOf([...defaults, rule("edit", "*", "deny"), rule("edit", "plans/**", "allow")]),
		).toEqual({ access: "some-paths", paths: ["plans/**"] });
		expect(accessOf([...defaults, rule("edit", "*", "allow")])).toEqual({
			access: "full",
			paths: [],
		});
		expect(accessOf(defaults)).toEqual({ access: "full", paths: [] });
	});

	it("takes paths one per line or comma-separated", () => {
		expect(parsePaths(" plans/**, docs/*.md\nsrc/a.ts \n\n")).toEqual([
			"plans/**",
			"docs/*.md",
			"src/a.ts",
		]);
	});
});
