import { describe, expect, it } from "vitest";

import { groupAgentLibrary, newAgentId } from "./agent-library";

const agent = (name: string, patch: Record<string, unknown> = {}) => ({
	name,
	mode: "primary" as const,
	permission: [],
	options: {},
	...patch,
});

describe("the agent library", () => {
	it("splits Kilo's agents into mine, my organization's and built-in, leaving out hidden ones", () => {
		const library = groupAgentLibrary(
			[
				agent("code", { native: true }),
				agent("title", { native: true, hidden: true }),
				agent("explore", { native: true, mode: "subagent" }),
				agent("security-reviewer", { source: "organization" }),
				agent("planner", { description: "Plans" }),
				agent("code-reviewer", { mode: "subagent" }),
			],
			[],
		);

		expect(library.mine.map((entry) => entry.name)).toEqual(["code-reviewer", "planner"]);
		expect(library.organization.map((entry) => entry.name)).toEqual(["security-reviewer"]);
		expect(library.builtIn.map((entry) => [entry.name, entry.disabled])).toEqual([
			["code", false],
			["explore", false],
		]);
	});

	it("keeps built-in agents turned off in the app, which Kilo no longer lists", () => {
		const library = groupAgentLibrary([agent("code", { native: true })], ["ask"]);

		expect(library.builtIn.map((entry) => [entry.name, entry.displayName, entry.disabled])).toEqual(
			[
				["ask", "Ask", true],
				["code", "Code", false],
			],
		);
	});

	it("marks an agent just turned off as disabled while Kilo still lists it", () => {
		const library = groupAgentLibrary([agent("ask", { native: true })], ["ask"]);

		expect(library.builtIn.map((entry) => [entry.name, entry.disabled])).toEqual([["ask", true]]);
	});

	it("keeps an agent just turned back on while Kilo restarts, as it was last listed", () => {
		const ask = agent("ask", { native: true, description: "Answers questions" });

		const library = groupAgentLibrary([agent("code", { native: true })], [], {
			known: new Map([["ask", ask]]),
			enabling: new Set(["ask"]),
		});

		expect(library.builtIn.map((entry) => [entry.name, entry.description, entry.disabled])).toEqual(
			[
				["ask", "Answers questions", false],
				["code", undefined, false],
			],
		);
	});

	it("keeps a disabled agent's description from when Kilo last listed it", () => {
		const library = groupAgentLibrary([], ["ask"], {
			known: new Map([["ask", agent("ask", { native: true, description: "Answers questions" })]]),
			enabling: new Set(),
		});

		expect(library.builtIn[0]).toMatchObject({
			name: "ask",
			description: "Answers questions",
			disabled: true,
		});
	});

	it("keeps my own hidden agents listed", () => {
		const library = groupAgentLibrary([agent("scratch", { hidden: true })], []);

		expect(library.mine.map((entry) => [entry.name, entry.hidden])).toEqual([["scratch", true]]);
	});

	it("keeps one of my agents turned off in its own section", () => {
		const planner = agent("planner", { description: "Plans" });
		const library = groupAgentLibrary([], ["planner"], {
			known: new Map([["planner", planner]]),
			enabling: new Set(),
		});

		expect(library.mine.map((entry) => [entry.name, entry.disabled])).toEqual([["planner", true]]);
		expect(library.builtIn).toEqual([]);
	});

	it("names a new agent from its title, avoiding names already taken", () => {
		expect(newAgentId("Code Reviewer!", [])).toBe("code-reviewer");
		expect(newAgentId("Planner", ["planner", "planner-2"])).toBe("planner-3");
		expect(newAgentId("   ", [])).toBe("agent");
	});
});
