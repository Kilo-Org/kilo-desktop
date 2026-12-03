import { describe, expect, it } from "vitest";

import { mentionsExtension } from "./remark-mentions";

type Node = { type: string; value?: string; children?: Node[]; data?: { hProperties?: object } };

const run = (text: string) => {
	const tree: Node = {
		type: "root",
		children: [{ type: "paragraph", children: [{ type: "text", value: text }] }],
	};
	const plugin = mentionsExtension([
		{ name: "Client", className: "text-emerald-600 dark:text-emerald-400" },
		{ name: "Webhooks", className: "text-amber-600 dark:text-amber-400" },
	])!.remarkPlugins![0] as () => (tree: Node) => void;
	plugin()(tree);
	return tree.children![0]!.children!;
};

describe("mentionsExtension", () => {
	it("colours known @mentions and ignores unknown ones or emails", () => {
		const nodes = run("@Client @Webhooks check foo@Client.com and @Unknown");
		expect(nodes.map((node) => node.type)).toEqual([
			"agentMention",
			"text",
			"agentMention",
			"text",
		]);
		expect(nodes[0]!.children![0]!.value).toBe("@Client");
		expect(nodes[0]!.data!.hProperties).toMatchObject({
			className: "font-medium text-emerald-600 dark:text-emerald-400",
		});
		expect(nodes[2]!.children![0]!.value).toBe("@Webhooks");
	});

	it("returns null when there are no targets", () => {
		expect(mentionsExtension([])).toBeNull();
	});
});
