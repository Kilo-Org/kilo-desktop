import {
	$applyNodeReplacement,
	DecoratorNode,
	type DOMExportOutput,
	type LexicalNode,
	type NodeKey,
	type SerializedLexicalNode,
	type Spread,
} from "lexical";
import type { FC, ReactNode } from "react";

import type { IconComponent } from "../../../contracts";
import { slashCategoryIcon } from "../../slash-commands/kilo-slash-icons";
import type { DirectiveItem } from "../directive";
import { useMentionIcon } from "../mention-icons";

export type SerializedDirectiveNode = Spread<
	{ directiveId: string; directiveType: string; label: string; text: string },
	SerializedLexicalNode
>;

/**
 * A chip in the rich input: a slash command or a mention. Atomic (selected
 * and deleted as one) and drawn by `DirectiveChip`; its text content is the
 * chip's text in the composer (its formatter's `serialize`), so the editor's
 * text is the composer's text.
 */
export class DirectiveNode extends DecoratorNode<ReactNode> {
	__item: DirectiveItem;
	__text: string;

	static override getType(): string {
		return "kilo-directive";
	}

	static override clone(node: DirectiveNode): DirectiveNode {
		return new DirectiveNode(node.__item, node.__text, node.__key);
	}

	static override importJSON(serialized: SerializedDirectiveNode): DirectiveNode {
		return $createDirectiveNode(
			{ id: serialized.directiveId, type: serialized.directiveType, label: serialized.label },
			serialized.text,
		);
	}

	constructor(item: DirectiveItem, text: string, key?: NodeKey) {
		super(key);
		this.__item = { id: item.id, type: item.type, label: item.label };
		this.__text = text;
	}

	override exportJSON(): SerializedDirectiveNode {
		return {
			type: DirectiveNode.getType(),
			version: 1,
			directiveId: this.__item.id,
			directiveType: this.__item.type,
			label: this.__item.label,
			text: this.__text,
		};
	}

	override createDOM(): HTMLElement {
		const span = document.createElement("span");
		span.className = "kilo-directive";
		span.contentEditable = "false";
		return span;
	}

	override updateDOM(): false {
		return false;
	}

	/** Copied out as its composer text, so a paste elsewhere reads as it would send. */
	override exportDOM(): DOMExportOutput {
		const element = document.createElement("span");
		element.textContent = this.__text;
		return { element };
	}

	override getTextContent(): string {
		return this.__text;
	}

	getItem(): DirectiveItem {
		return this.__item;
	}

	override isInline(): true {
		return true;
	}

	override isIsolated(): true {
		return true;
	}

	override isKeyboardSelectable(): true {
		return true;
	}

	override decorate(): ReactNode {
		return <DirectiveChip item={this.__item} />;
	}
}

export function $createDirectiveNode(item: DirectiveItem, text: string): DirectiveNode {
	return $applyNodeReplacement(new DirectiveNode(item, text));
}

export function $isDirectiveNode(node: LexicalNode | null | undefined): node is DirectiveNode {
	return node instanceof DirectiveNode;
}

/** A chip: its mention source's icon, or its slash category's. */
const DirectiveChip: FC<{ item: DirectiveItem }> = ({ item }) => {
	const icon = useMentionIcon(item.type) ?? slashCategoryIcon(item.type);
	return (
		<span
			data-slot="directive-text-chip"
			data-directive-type={item.type}
			data-directive-id={item.id}
			aria-label={`${item.type}: ${item.label}`}
			className="kilo-directive-chip"
		>
			<ChipIcon icon={icon} />
			{item.label}
		</span>
	);
};

/**
 * Renders a chip's icon: a mention source's contributed component or a slash
 * category's module-level one, both stable across renders.
 */
const ChipIcon: FC<{ icon: IconComponent }> = ({ icon: Icon }) => <Icon />;
