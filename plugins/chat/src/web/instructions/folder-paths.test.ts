import { describe, expect, it } from "vitest";

import { parentOf, relativeTo } from "./folder-paths";

describe("parentOf", () => {
	it("keeps POSIX case, where folders differing in case are different folders", () => {
		expect(parentOf("/projects/App/AGENTS.md")).not.toBe(parentOf("/projects/app/AGENTS.md"));
	});

	it("names the same Windows drive folder regardless of case and separators", () => {
		expect(parentOf("C:\\Projects\\App\\AGENTS.md")).toBe(parentOf("c:/projects/app/AGENTS.md"));
	});

	it("names the same Windows UNC folder regardless of case and separators", () => {
		expect(parentOf("\\\\Server\\Share\\App\\AGENTS.md")).toBe(
			parentOf("//server/share/app/AGENTS.md"),
		);
	});
});

describe("relativeTo", () => {
	it("answers a path inside the folder relative to it, with either separator", () => {
		expect(relativeTo("/projects/app/", "/projects/app/packages/ui/AGENTS.md")).toBe(
			"packages/ui/AGENTS.md",
		);
		expect(relativeTo("C:\\app", "C:\\app\\AGENTS.md")).toBe("AGENTS.md");
	});

	it("answers a path outside the folder unchanged", () => {
		expect(relativeTo("/projects/app", "/projects/AGENTS.md")).toBe("/projects/AGENTS.md");
	});
});
