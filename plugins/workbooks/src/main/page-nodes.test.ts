import { describe, expect, it } from "vitest";

import { FakePages } from "../test/fake-pages";
import { readPageNodes } from "./page-nodes";

async function pageWith(pages: FakePages, markdown: string): Promise<string> {
	const projectId = pages.addProject("P", "");
	const { page_id } = (await pages.call("create_page", {
		project_id: projectId,
		title: "Page",
		markdown,
		nonce: "n",
	})) as { page_id: string };
	return page_id;
}

describe("readPageNodes", () => {
	it("reads every top-level node with its markdown, past one outline page", async () => {
		const pages = new FakePages();
		const paragraphs = Array.from({ length: 150 }, (_, index) => `Line ${index}`);
		const pageId = await pageWith(pages, `## Notes\n\n${paragraphs.join("\n\n")}\n\n- a\n- b`);

		const read = await readPageNodes(pages, { page_id: pageId });

		expect(read.blocks).toHaveLength(152);
		expect(read.blocks.map((block) => block.markdown)).toEqual([
			"## Notes",
			...paragraphs,
			"- a\n- b",
		]);
		expect(read.revision).toBe("r1");
	});

	it("reads again when the page changes between the outline and its nodes", async () => {
		const pages = new FakePages();
		const pageId = await pageWith(pages, "First");
		let outlineReads = 0;
		const racing = {
			call: async (tool: string, args: Readonly<Record<string, unknown>>) => {
				if (tool === "read_page" && args.include_content === false) {
					outlineReads += 1;
					const outline = await pages.call(tool, args);
					if (outlineReads === 1) {
						const page = pages.pages.get(pageId)!;
						await pages.call("edit_page", {
							page_id: pageId,
							revision: `r${page.revision}`,
							nonce: "edit",
							operations: [{ op: "insert_markdown", markdown: "Second" }],
						});
					}
					return outline;
				}
				return pages.call(tool, args);
			},
		};

		const read = await readPageNodes(racing, { page_id: pageId });

		expect(outlineReads).toBe(2);
		expect(read.revision).toBe("r2");
		expect(read.blocks.map((block) => block.markdown)).toEqual(["First", "Second"]);
	});
});
