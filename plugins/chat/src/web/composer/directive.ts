/**
 * A chip in the composer's text: a slash command or a mention. The composer
 * holds plain text; a formatter writes a chip into it (`serialize`) and finds
 * the chips in it again (`parse`), so the rich input can draw them.
 */
export interface DirectiveItem {
	readonly id: string;
	/** The chip's kind: a slash category (`command`) or a mention source's type (`m_…`). */
	readonly type: string;
	readonly label: string;
}

export type DirectiveSegment =
	| { readonly kind: "text"; readonly text: string }
	| ({ readonly kind: "mention" } & DirectiveItem);

export interface DirectiveFormatter {
	/** The chip's text in the composer. */
	serialize(item: DirectiveItem): string;
	/** The text as plain text and chips, in order. */
	parse(text: string): readonly DirectiveSegment[];
}
