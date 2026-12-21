import { describe, expect, it } from "vitest";

import { parseMemoryItems } from "./project-memory";

describe("Kilo's memory notes", () => {
	it("reads each note's group, section, key, text and time", () => {
		const items = [
			"- id=project.md:Facts:testing type=project_fact source=project.md section=Facts key=testing topics=project terms=testing,tests updated=2026-12-21T17:25:20.936Z created=2026-12-21T17:25:20.936Z timeSource=x stale=no expires=never :: Tests boot real kernels",
			"- id=environment.md:Commands:use_pnpm type=environment source=environment.md section=Commands key=use_pnpm topics=environment terms=a updated=2026-12-21T17:25:21.081Z created=x :: Use pnpm :: never npm",
			"not a note",
		].join("\n");

		expect(parseMemoryItems(items)).toEqual([
			{
				id: "project.md:Facts:testing",
				key: "testing",
				group: "project",
				section: "Facts",
				text: "Tests boot real kernels",
				updatedAt: Date.parse("2026-12-21T17:25:20.936Z"),
			},
			{
				id: "environment.md:Commands:use_pnpm",
				key: "use_pnpm",
				group: "environment",
				section: "Commands",
				text: "Use pnpm :: never npm",
				updatedAt: Date.parse("2026-12-21T17:25:21.081Z"),
			},
		]);
	});

	it("has no notes before memory is set up", () => {
		expect(parseMemoryItems("")).toEqual([]);
	});
});
