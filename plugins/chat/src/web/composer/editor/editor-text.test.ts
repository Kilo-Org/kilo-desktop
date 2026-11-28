import { $getRoot, $isElementNode, createEditor, type LexicalEditor } from "lexical";
import { describe, expect, it } from "vitest";

import { createKiloSlashFormatter } from "../../slash-commands/kilo-slash-command";
import { combineFormatters, createMentionFormatter } from "../mention-codec";
import { leadingSlashTrigger, wordTrigger } from "./composer-typeahead";
import { $isDirectiveNode, DirectiveNode } from "./directive-node";
import {
	$caretOffset,
	$countDirectives,
	$readEditorText,
	$selectOffset,
	$writeEditorText,
	countDirectives,
} from "./editor-text";

const formatter = combineFormatters(
	createKiloSlashFormatter(new Map([["review", "command"]])),
	createMentionFormatter([
		{
			key: "kilo.files/files",
			trigger: "@",
			title: "Files",
			implementation: { search: async () => [], resolve: async () => ({}) },
		},
	]),
	(type) => type.startsWith("m_"),
);

const MENTION = ":m_kilo_files_files[a.ts]{name=src%2Fa.ts}";

function editorWith(text: string): LexicalEditor {
	const editor = createEditor({
		nodes: [DirectiveNode],
		onError: (error) => {
			throw error;
		},
	});
	editor.update(() => $writeEditorText(text, formatter), { discrete: true });
	return editor;
}

const read = <T>(editor: LexicalEditor, fn: () => T) => editor.getEditorState().read(fn);

describe("the editor's text", () => {
	it("reads back as written: lines as paragraphs, chips as their composer text", () => {
		const text = `/review the diff\nsee ${MENTION} please`;
		const editor = editorWith(text);

		expect(read(editor, $readEditorText)).toBe(text);
		expect(read(editor, $countDirectives)).toBe(2);
		expect(countDirectives(text, formatter)).toBe(2);
		expect(
			read(editor, () =>
				$getRoot()
					.getChildren()
					.flatMap((paragraph) => ($isElementNode(paragraph) ? paragraph.getChildren() : []))
					.filter($isDirectiveNode)
					.map((node) => node.getItem()),
			),
		).toEqual([
			{ id: "review", type: "command", label: "review" },
			{ id: "src/a.ts", type: "m_kilo_files_files", label: "a.ts" },
		]);
	});

	it("puts the caret back at an offset, before or after a chip it falls in", () => {
		const editor = editorWith(`ab ${MENTION} cd`);
		const caretAt = (offset: number) => {
			editor.update(() => $selectOffset(offset), { discrete: true });
			return read(editor, () => $caretOffset());
		};

		expect(caretAt(1)).toBe(1);
		expect(caretAt(4)).toBe(3);
		expect(caretAt(3 + MENTION.length - 1)).toBe(3 + MENTION.length);
		expect(caretAt(100)).toBe(`ab ${MENTION} cd`.length);
	});
});

describe("the menus' triggers", () => {
	it("opens a mention menu on its trigger at the start of a word", () => {
		const at = wordTrigger("@");
		const editor = editorWith("");

		expect(at("see @src/a", editor)).toEqual({
			leadOffset: 4,
			matchingString: "src/a",
			replaceableString: "@src/a",
		});
		expect(at("@", editor)?.matchingString).toBe("");
		expect(at("mail@host", editor)).toBeNull();
		expect(at("@a b", editor)).toBeNull();
	});

	it("opens the / menu only while the whole draft is /name", () => {
		expect(leadingSlashTrigger("/rev", editorWith("/rev"))).toEqual({
			leadOffset: 0,
			matchingString: "rev",
			replaceableString: "/rev",
		});
		expect(leadingSlashTrigger("/rev", editorWith("/rev\nmore"))).toBeNull();
		expect(leadingSlashTrigger("see /rev", editorWith("see /rev"))).toBeNull();
	});
});
