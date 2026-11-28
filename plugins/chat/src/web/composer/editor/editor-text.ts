/*
 * The rich input's content as the composer's text, and back. One paragraph
 * per line; a chip's text is its formatter's (`DirectiveNode`). The caret
 * offsets are adapted from @assistant-ui/react-lexical's runtime offsets
 * (MIT, see THIRD_PARTY_NOTICES.md).
 */
import {
	$createParagraphNode,
	$createTextNode,
	$getRoot,
	$getSelection,
	$isElementNode,
	$isRangeSelection,
	$isTextNode,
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

/** The collapsed caret's offset in the editor's text; undefined for a range selection. */
export function $caretOffset(): number | undefined {
	const selection = $getSelection();
	if (!$isRangeSelection(selection) || !selection.isCollapsed()) return undefined;
	const { anchor } = selection;
	let offset = 0;
	const paragraphs = $getRoot().getChildren();
	for (const [index, paragraph] of paragraphs.entries()) {
		if (!$isElementNode(paragraph)) continue;
		const children = paragraph.getChildren();
		if (anchor.type === "element" && anchor.key === paragraph.getKey()) {
			for (const child of children.slice(0, anchor.offset)) offset += child.getTextContent().length;
			return offset;
		}
		for (const child of children) {
			if (anchor.key === child.getKey())
				return offset + (anchor.type === "text" ? anchor.offset : 0);
			offset += child.getTextContent().length;
		}
		if (index < paragraphs.length - 1) offset += 1;
	}
	return undefined;
}

function $selectBefore(parent: LexicalNode, child: LexicalNode, after: boolean): void {
	if (!$isElementNode(parent)) return;
	const index = child.getIndexWithinParent() + (after ? 1 : 0);
	parent.select(index, index);
}

/** Puts the caret at `offset` in the editor's text, before or after a chip it falls inside. */
export function $selectOffset(offset: number): void {
	let remaining = offset;
	const paragraphs = $getRoot().getChildren();
	for (const [index, paragraph] of paragraphs.entries()) {
		if (!$isElementNode(paragraph)) continue;
		for (const child of paragraph.getChildren()) {
			const length = child.getTextContent().length;
			if ($isTextNode(child) && remaining <= length) {
				child.select(remaining, remaining);
				return;
			}
			if (!$isTextNode(child) && remaining < length) {
				$selectBefore(paragraph, child, remaining * 2 > length);
				return;
			}
			remaining -= length;
		}
		if (remaining === 0 || index === paragraphs.length - 1) {
			paragraph.selectEnd();
			return;
		}
		remaining -= 1;
	}
	$getRoot().selectEnd();
}
