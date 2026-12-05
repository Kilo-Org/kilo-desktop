/*
 * The rich input's content as the composer's text, and back. One paragraph
 * per line; a chip's text is its formatter's (`DirectiveNode`). A caret
 * offset counts characters of that text, a chip counting as its whole text.
 */
import {
	$createParagraphNode,
	$createTextNode,
	$getRoot,
	$getSelection,
	$isElementNode,
	$isRangeSelection,
	$isTextNode,
	type ElementNode,
	type LexicalNode,
} from "lexical";

import type { DirectiveFormatter } from "../directive";
import { $createDirectiveNode, $isDirectiveNode } from "./directive-node";

/** The editor's text: its paragraphs' text, one per line. */
export function $readEditorText(): string {
	return $getRoot()
		.getChildren()
		.filter($isElementNode)
		.map((paragraph) =>
			paragraph
				.getChildren()
				.map((child) => child.getTextContent())
				.join(""),
		)
		.join("\n");
}

/** How many chips the editor holds. */
export function $countDirectives(): number {
	let count = 0;
	for (const paragraph of $getRoot().getChildren()) {
		if (!$isElementNode(paragraph)) continue;
		for (const child of paragraph.getChildren()) if ($isDirectiveNode(child)) count += 1;
	}
	return count;
}

/** How many chips `formatter` finds in `text`. */
export function countDirectives(text: string, formatter: DirectiveFormatter): number {
	return text
		.split("\n")
		.reduce(
			(count, line) =>
				count + formatter.parse(line).filter((segment) => segment.kind === "mention").length,
			0,
		);
}

/** Replaces the editor's content with `text`, its chips found by `formatter`. */
export function $writeEditorText(text: string, formatter: DirectiveFormatter): void {
	const root = $getRoot();
	root.clear();
	for (const line of text.split("\n")) {
		const paragraph = $createParagraphNode();
		for (const segment of formatter.parse(line)) {
			if (segment.kind === "text") {
				if (segment.text) paragraph.append($createTextNode(segment.text));
			} else {
				paragraph.append($createDirectiveNode(segment, formatter.serialize(segment)));
			}
		}
		root.append(paragraph);
	}
}

interface Span {
	readonly paragraph: LexicalNode;
	readonly node: LexicalNode;
	/** Where the node's text starts in the editor's text. */
	readonly start: number;
	readonly length: number;
}

/** Every inline node with where its text sits in the editor's text (paragraph breaks count one). */
function $spans(): { spans: Span[]; paragraphStarts: Map<string, number>; length: number } {
	const spans: Span[] = [];
	const paragraphStarts = new Map<string, number>();
	let position = 0;
	const paragraphs = $getRoot().getChildren().filter($isElementNode);
	paragraphs.forEach((paragraph, index) => {
		if (index > 0) position += 1;
		paragraphStarts.set(paragraph.getKey(), position);
		for (const node of paragraph.getChildren()) {
			const length = node.getTextContent().length;
			spans.push({ paragraph, node, start: position, length });
			position += length;
		}
	});
	return { spans, paragraphStarts, length: position };
}

/** The collapsed caret's offset in the editor's text; undefined for a range selection. */
export function $caretOffset(): number | undefined {
	const selection = $getSelection();
	if (!$isRangeSelection(selection) || !selection.isCollapsed()) return undefined;
	const { anchor } = selection;
	const { spans, paragraphStarts } = $spans();
	const paragraphStart = paragraphStarts.get(anchor.key);
	if (anchor.type === "element" && paragraphStart !== undefined) {
		const before = spans.filter((span) => span.paragraph.getKey() === anchor.key);
		return before
			.slice(0, anchor.offset)
			.reduce((offset, span) => offset + span.length, paragraphStart);
	}
	const span = spans.find((candidate) => candidate.node.getKey() === anchor.key);
	if (!span) return undefined;
	return span.start + (anchor.type === "text" ? anchor.offset : 0);
}

/** Puts the caret at `offset` in the editor's text, before or after a chip it falls inside. */
export function $selectOffset(offset: number): void {
	const { spans, paragraphStarts, length } = $spans();
	const target = Math.max(0, Math.min(offset, length));
	for (const span of spans) {
		const within = target - span.start;
		if (within < 0) break;
		if ($isTextNode(span.node) && within <= span.length) {
			span.node.select(within, within);
			return;
		}
		if (!$isTextNode(span.node) && within < span.length) {
			const index = span.node.getIndexWithinParent() + (within * 2 > span.length ? 1 : 0);
			(span.paragraph as ElementNode).select(index, index);
			return;
		}
	}
	// No text node holds the offset: an empty paragraph, or the end of one after a chip.
	let paragraph: ElementNode | undefined;
	for (const candidate of $getRoot().getChildren().filter($isElementNode)) {
		const start = paragraphStarts.get(candidate.getKey());
		if (start !== undefined && start <= target) paragraph = candidate;
	}
	if (paragraph) paragraph.selectEnd();
	else $getRoot().selectEnd();
}
