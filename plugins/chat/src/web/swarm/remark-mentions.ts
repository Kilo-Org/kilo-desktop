import type { MarkdownRendererExtension } from "@kilo-desktop/ui/lib/markdown-extension";

interface MdNode {
	type: string;
	value?: string;
	children?: MdNode[];
	data?: { hName?: string; hProperties?: Record<string, unknown> };
}

/** Code is shown as written; links keep their text whole. */
const SKIP = new Set(["code", "inlineCode", "html", "link", "linkReference", "image"]);

export interface MentionTarget {
	readonly name: string;
	readonly className: string;
}

const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function buildPattern(targets: readonly MentionTarget[]): RegExp | null {
	const names = targets
		.map((target) => target.name.trim())
		.filter(Boolean)
		.toSorted((a, b) => b.length - a.length);
	if (names.length === 0) return null;
	// Match @Name when preceded by start or non-word char, and followed by end or non-word char.
	return new RegExp(`(^|[^\\w@])@(${names.map(escapeRegex).join("|")})(?=$|[^\\w-])`, "gi");
}

function split(
	value: string,
	pattern: RegExp,
	byLowerName: ReadonlyMap<string, MentionTarget>,
): MdNode[] | null {
	const nodes: MdNode[] = [];
	let at = 0;
	for (const match of value.matchAll(pattern)) {
		const prefix = match[1] ?? "";
		const matchedName = match[2] ?? "";
		const target = byLowerName.get(matchedName.toLowerCase());
		if (!target) continue;
		const start = match.index + prefix.length;
		if (start > at) nodes.push({ type: "text", value: value.slice(at, start) });
		nodes.push({
			type: "agentMention",
			data: {
				hName: "span",
				hProperties: {
					className: `font-medium ${target.className}`,
					dataQaId: "swarm-board-mention",
				},
			},
			children: [{ type: "text", value: `@${matchedName}` }],
		});
		at = start + 1 + matchedName.length;
	}
	if (nodes.length === 0) return null;
	if (at < value.length) nodes.push({ type: "text", value: value.slice(at) });
	return nodes;
}

function walk(
	node: MdNode,
	pattern: RegExp,
	byLowerName: ReadonlyMap<string, MentionTarget>,
): void {
	if (!node.children || SKIP.has(node.type)) return;
	node.children = node.children.flatMap((child) => {
		if (child.type === "text" && child.value) {
			return split(child.value, pattern, byLowerName) ?? [child];
		}
		walk(child, pattern, byLowerName);
		return [child];
	});
}

/**
 * Colours `@AgentName` mentions in a post's prose using each team member's
 * avatar colour so readers can scan who is speaking to whom.
 */
export function mentionsExtension(
	targets: readonly MentionTarget[],
): MarkdownRendererExtension | null {
	const pattern = buildPattern(targets);
	if (!pattern) return null;
	const byLowerName = new Map(targets.map((target) => [target.name.trim().toLowerCase(), target]));
	return { remarkPlugins: [() => (tree: MdNode) => walk(tree, pattern, byLowerName)] };
}
