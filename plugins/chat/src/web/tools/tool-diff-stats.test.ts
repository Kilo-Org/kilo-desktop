import type { SessionMessageAssistantTool } from "@kilocode/client";
import { describe, expect, it } from "vitest";

import { tool } from "../../test/kilo2/fixtures";
import { getToolDiffStats } from "./tool-diff-stats";

const BACKEND_DIFF = `diff --git a/x.ts b/x.ts
--- a/x.ts
+++ b/x.ts
@@ -1 +1,2 @@
-a
+b
+c
`;

/** A settled call that reported `files` (v2 `metadata.files`). */
const withFileDiffs = (
	name: string,
	input: Record<string, unknown>,
	files: readonly Record<string, unknown>[],
): SessionMessageAssistantTool =>
	tool(name, input, "", {
		state: {
			status: "completed",
			input: input as never,
			content: [{ type: "text", text: "Edited" }],
			metadata: { files } as never,
		},
	});

const running = (name: string, input: Record<string, unknown>): SessionMessageAssistantTool =>
	tool(name, input, "", { state: { status: "running", input: input as never } as never });

describe("getToolDiffStats", () => {
	it("counts write content as pure additions", () => {
		expect(getToolDiffStats(tool("write", { path: "/a.txt", content: "one\ntwo\n" }))).toEqual({
			added: 2,
			removed: 0,
		});
	});

	it("counts edit old/new string replacements", () => {
		const edit = tool("edit", {
			path: "/a.txt",
			oldString: "one\ntwo\nthree\n",
			newString: "one\n2\nthree\nfour\n",
		});
		expect(getToolDiffStats(edit)).toEqual({ added: 2, removed: 1 });
	});

	it("prefers the backend file diffs' counts over args", () => {
		const edit = withFileDiffs("edit", { path: "/x.ts", oldString: "a", newString: "b" }, [
			{ file: "/x.ts", patch: BACKEND_DIFF, additions: 2, deletions: 1, status: "modified" },
		]);
		expect(getToolDiffStats(edit)).toEqual({ added: 2, removed: 1 });
	});

	it("sums a patch's backend file diffs", () => {
		const patch = withFileDiffs("patch", { patchText: "*** Begin Patch\n*** End Patch" }, [
			{ file: "/x.ts", patch: BACKEND_DIFF, additions: 2, deletions: 1, status: "modified" },
			{ file: "/y.ts", patch: "", additions: 4, deletions: 0, status: "added" },
		]);
		expect(getToolDiffStats(patch)).toEqual({ added: 6, removed: 1 });
	});

	it("counts patch additions and deletions from the patch text", () => {
		const patch = tool("patch", {
			patchText: "*** Begin Patch\n*** Update File: x.ts\n@@\n-old\n+new\n+more\n*** End Patch",
		});
		expect(getToolDiffStats(patch)).toEqual({ added: 2, removed: 1 });
	});

	it("skips in-flight calls whose args are still streaming", () => {
		expect(getToolDiffStats(running("write", { path: "/a.txt", content: "one\n" }))).toBeNull();
	});

	it("returns null for non-mutation tools", () => {
		expect(getToolDiffStats(tool("shell", { command: "ls" }))).toBeNull();
	});

	it("returns null for mutation calls without content or with an empty patch", () => {
		expect(getToolDiffStats(tool("write", {}))).toBeNull();
		expect(getToolDiffStats(tool("edit", {}))).toBeNull();
		expect(getToolDiffStats(tool("patch", {}))).toBeNull();
		expect(
			getToolDiffStats(tool("patch", { patchText: "*** Begin Patch\n*** End Patch" })),
		).toBeNull();
	});
});
