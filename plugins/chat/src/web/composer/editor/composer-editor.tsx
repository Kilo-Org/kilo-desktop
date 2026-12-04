import { LexicalComposer } from "@lexical/react/LexicalComposer";
import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import { ContentEditable } from "@lexical/react/LexicalContentEditable";
import { LexicalErrorBoundary } from "@lexical/react/LexicalErrorBoundary";
import { HistoryPlugin } from "@lexical/react/LexicalHistoryPlugin";
import { PlainTextPlugin } from "@lexical/react/LexicalPlainTextPlugin";
import { mergeRegister } from "@lexical/utils";
import {
	$getRoot,
	COMMAND_PRIORITY_HIGH,
	COMMAND_PRIORITY_LOW,
	HISTORY_MERGE_TAG,
	KEY_ENTER_COMMAND,
	KEY_TAB_COMMAND,
	PASTE_COMMAND,
	SKIP_DOM_SELECTION_TAG,
	type LexicalEditor,
} from "lexical";
import {
	useEffect,
	useLayoutEffect,
	useRef,
	type CSSProperties,
	type ReactNode,
	type Ref,
} from "react";

import { useLatestRef } from "@kilo-desktop/ui/hooks/use-latest-ref";
import { cn } from "@kilo-desktop/ui/lib/utils";

import type { ComposerDraft } from "../composer-draft";
import type { DirectiveFormatter } from "../directive";
import { isSendEnter, type SendMode } from "../send-key";
import { DirectiveNode } from "./directive-node";
import {
	$caretOffset,
	$countDirectives,
	$readEditorText,
	$selectOffset,
	$writeEditorText,
	countDirectives,
} from "./editor-text";

/** Marks the editor updates that show the draft's text, which must not write it back. */
const SYNC_TAG = "kilo-composer-sync";

const reportError = (error: Error) =>
	console.error("[kilo.chat] The composer's editor failed", error);

/**
 * The composer's Lexical editor, around the whole composer so its menus
 * (`ComposerTypeahead`) can sit anywhere in it. `ComposerEditable` draws
 * the input itself.
 */
export function ComposerEditorProvider({ children }: { children: ReactNode }) {
	return (
		<LexicalComposer
			initialConfig={{
				namespace: "kilo-composer",
				nodes: [DirectiveNode],
				onError: reportError,
				theme: { paragraph: "kilo-composer-paragraph" },
			}}
		>
			{children}
		</LexicalComposer>
	);
}

export interface ComposerEditableProps {
	readonly ref?: Ref<HTMLDivElement>;
	readonly draft: ComposerDraft;
	/** Writes and reads chips (slash commands, mentions) in the composer's text. */
	readonly formatter: DirectiveFormatter;
	readonly placeholder: string;
	/** Which Enter key submits (`"enter"` or `"ctrlEnter"`). Defaults to `"enter"`. */
	readonly submitMode?: SendMode | "none";
	/** A send Enter (no menu open): send, queue, or whatever the composer makes of it. */
	readonly onEnter: () => void;
	/** Shift+Tab; returns whether it was used (the agent cycled). */
	readonly onShiftTab: () => boolean;
	/** Inline sizing, e.g. a `maxHeight` replacing the default auto-grow cap. */
	readonly style?: CSSProperties | undefined;
	readonly className?: string | undefined;
}

/**
 * The composer's rich input: plain text with chips for slash commands and
 * mentions, Enter to send (Shift+Enter for a new line), undo history, and
 * pasted files added to the draft as attachments. It shows the draft's
 * text and writes its own typing back (`DraftSyncPlugin`).
 */
export function ComposerEditable({
	ref,
	draft,
	formatter,
	placeholder,
	submitMode = "enter",
	onEnter,
	onShiftTab,
	style,
	className,
}: ComposerEditableProps) {
	return (
		<div ref={ref} className={cn("kilo-composer-editor overflow-y-auto", className)} style={style}>
			<PlainTextPlugin
				contentEditable={
					<ContentEditable
						className="kilo-composer-editable"
						aria-label="Message input"
						data-qa-id="kilo-composer-input"
						aria-placeholder={placeholder}
						placeholder={<div className="kilo-composer-placeholder">{placeholder}</div>}
					/>
				}
				ErrorBoundary={LexicalErrorBoundary}
			/>
			<HistoryPlugin delay={1000} />
			<DraftSyncPlugin draft={draft} formatter={formatter} />
			<ComposerKeysPlugin submitMode={submitMode} onEnter={onEnter} onShiftTab={onShiftTab} />
			<AttachmentPastePlugin draft={draft} />
		</div>
	);
}

const isEditorFocused = (editor: LexicalEditor) => {
	const root = editor.getRootElement();
	return !!root && !!document.activeElement && root.contains(document.activeElement);
};

/** Tags an update that rewrites the editor, leaving the DOM selection alone unless it has focus. */
const syncTags = (editor: LexicalEditor, ...tags: string[]) =>
	isEditorFocused(editor) ? [SYNC_TAG, ...tags] : [SYNC_TAG, SKIP_DOM_SELECTION_TAG, ...tags];

/**
 * Keeps the editor and the draft's text the same: typing is written to the
 * draft, and text set from outside (a restore, an insert, a send emptying
 * the composer) replaces the editor's content, its chips found by the
 * formatter. A formatter that learns new chips (slash commands loading) turns
 * untouched text into chips, keeping the caret.
 */
function DraftSyncPlugin({
	draft,
	formatter,
}: {
	draft: ComposerDraft;
	formatter: DirectiveFormatter;
}) {
	const [editor] = useLexicalComposerContext();
	const latestFormatter = useLatestRef(formatter);
	/** The text the editor shows, as it last wrote or was given it. */
	const shown = useRef<string | null>(null);

	useEffect(
		() =>
			editor.registerUpdateListener(({ editorState, tags, dirtyElements, dirtyLeaves }) => {
				if (tags.has(SYNC_TAG) || (dirtyElements.size === 0 && dirtyLeaves.size === 0)) return;
				const text = editorState.read($readEditorText);
				if (text === shown.current) return;
				shown.current = text;
				draft.setText(text);
			}),
		[draft, editor],
	);

	useLayoutEffect(() => {
		const show = () => {
			const { text } = draft.getSnapshot();
			if (text === shown.current) return;
			shown.current = text;
			editor.update(
				() => {
					$writeEditorText(text, latestFormatter.current);
					$getRoot().selectEnd();
				},
				{ tag: syncTags(editor) },
			);
		};
		show();
		return draft.subscribe(show);
	}, [draft, editor, latestFormatter]);

	useEffect(() => {
		if (editor.isComposing()) return;
		const { text } = draft.getSnapshot();
		const chips = editor.getEditorState().read($countDirectives);
		if (countDirectives(text, formatter) <= chips) return;
		editor.update(
			() => {
				const caret = $caretOffset();
				$writeEditorText(text, formatter);
				if (caret !== undefined) $selectOffset(caret);
			},
			{ tag: syncTags(editor, HISTORY_MERGE_TAG) },
		);
	}, [draft, editor, formatter]);

	return null;
}

/**
 * Enter (without Shift, Ctrl or Cmd) goes to the composer instead of
 * starting a new line; Shift+Tab too when the composer uses it. Below the
 * open menus' priority (`ComposerTypeahead`), so a menu takes them first.
 */
function ComposerKeysPlugin({
	submitMode,
	onEnter,
	onShiftTab,
}: {
	submitMode: SendMode | "none";
	onEnter: () => void;
	onShiftTab: () => boolean;
}) {
	const [editor] = useLexicalComposerContext();
	const latest = useLatestRef({ submitMode, onEnter, onShiftTab });
	useEffect(
		() =>
			mergeRegister(
				editor.registerCommand(
					KEY_ENTER_COMMAND,
					(event) => {
						if (!event || event.keyCode === 229) return false;
						if (!isSendEnter(event, latest.current.submitMode)) return false;
						event.preventDefault();
						latest.current.onEnter();
						return true;
					},
					COMMAND_PRIORITY_HIGH,
				),
				editor.registerCommand(
					KEY_TAB_COMMAND,
					(event) => {
						if (!event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return false;
						if (event.isComposing || !latest.current.onShiftTab()) return false;
						event.preventDefault();
						return true;
					},
					COMMAND_PRIORITY_LOW,
				),
			),
		[editor, latest],
	);
	return null;
}

/**
 * Pasted files become attachments. Ahead of the plain-text plugin's paste, so
 * returning true (and preventing the event) keeps it from inserting their
 * names as text.
 */
function AttachmentPastePlugin({ draft }: { draft: ComposerDraft }) {
	const [editor] = useLexicalComposerContext();
	useEffect(
		() =>
			editor.registerCommand(
				PASTE_COMMAND,
				(event) => {
					const data =
						event instanceof ClipboardEvent
							? event.clipboardData
							: event instanceof InputEvent
								? event.dataTransfer
								: null;
					const files = Array.from(data?.files ?? []);
					if (files.length === 0) return false;
					event.preventDefault();
					draft.addFiles(files);
					return true;
				},
				COMMAND_PRIORITY_HIGH,
			),
		[draft, editor],
	);
	return null;
}
