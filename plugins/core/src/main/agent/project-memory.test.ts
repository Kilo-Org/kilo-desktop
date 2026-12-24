import { afterEach, describe, expect, it, vi } from "vitest";

import { KiloProjectMemory } from "../../contracts";
import { bootAgent, cleanUpAgents } from "../../test/agent/boot";
import { parseMemoryItems } from "./project-memory";

describe("project memory edits", () => {
	afterEach(async () => {
		vi.restoreAllMocks();
		await cleanUpAgents();
	});

	async function setUp(added: number, extraNote = "") {
		const { kernel } = await bootAgent();
		const memory = kernel.kernelSdk.domainObjects.get(KiloProjectMemory)!.methods;
		const writes: unknown[] = [];
		vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
			const request = new Request(input);
			if (request.method === "GET") {
				return Response.json({
					root: "/memory",
					state: { enabled: true },
					items: `- id=project.md:Facts:testing source=project.md section=Facts key=testing :: Use pnpm\n${extraNote}`,
				});
			}
			writes.push(await request.json());
			if (request.url.includes("/memory/forget")) return Response.json({ removed: 1 });
			return Response.json({ added, skipped: added ? [] : [{ reason: "out_of_scope" }] });
		});
		return { memory, writes };
	}

	it("reports a skipped replacement without forgetting the original", async () => {
		const { memory, writes } = await setUp(0);
		await expect(
			memory.remember({
				directory: "/app",
				text: "New note",
				group: "project",
				replaces: "testing",
			}),
		).rejects.toThrow(/not saved/);
		expect(writes).toEqual([
			{ text: "New note", file: "project.md", section: "Facts", key: "testing" },
		]);
	});

	it("saves a moved note before forgetting only its original ID", async () => {
		const { memory, writes } = await setUp(1);
		await memory.remember({
			directory: "/app",
			text: "Use bun",
			group: "environment",
			replaces: "testing",
		});
		expect(writes).toEqual([
			{ text: "Use bun", file: "environment.md", key: "testing" },
			{ query: "project.md:Facts:testing" },
		]);
	});

	it("does not delete notes when the key is ambiguous", async () => {
		const { memory, writes } = await setUp(
			1,
			"- id=environment.md:Commands:testing source=environment.md section=Commands key=testing :: Use bun",
		);
		await expect(memory.forget({ directory: "/app", key: "testing" })).rejects.toThrow(
			/Multiple notes/,
		);
		expect(writes).toEqual([]);
	});
});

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
