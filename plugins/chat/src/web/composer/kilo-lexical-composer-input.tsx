import { useLatestRef } from "@kilo-desktop/ui/hooks/use-latest-ref";
import { cn } from "@kilo-desktop/ui/lib/utils";
import { useAui, useAuiState } from "@assistant-ui/react";
import { LexicalComposerInput } from "@assistant-ui/react-lexical";
import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import {
	COMMAND_PRIORITY_CRITICAL,
	COMMAND_PRIORITY_HIGH,
	COMMAND_PRIORITY_LOW,
	KEY_ENTER_COMMAND,
	PASTE_COMMAND,
} from "lexical";
import type { AssistantState, Unstable_DirectiveFormatter } from "@assistant-ui/react";
import {
	type CSSProperties,
	type FC,
	type KeyboardEvent,
	type Ref,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
} from "react";

import { KiloDirectiveChip } from "./directive-chip";
import { isSendEnter } from "./send-key";

type SubmitMode = "enter" | "ctrlEnter" | "none";

type KiloLexicalComposerInputProps = {
	ref?: Ref<HTMLDivElement>;
	/** Writes and reads chips (slash commands, mentions) in the composer's text. */
	formatter: Unstable_DirectiveFormatter;
	placeholder?: string;
	disabled?: boolean;
	cancelOnEscape?: boolean;
	submitMode?: SubmitMode;
	onKeyDown?: (event: KeyboardEvent<HTMLDivElement>) => void;
	/** Takes the send Enter (per `submitMode`) before sending or queueing does, when it returns true. */
	onEnter?: () => boolean;
	/** Inline sizing, e.g. a `maxHeight` replacing the default auto-grow cap. */
	style?: CSSProperties | undefined;
};

/**
 * The composer's rich input (Lexical): chips for slash commands and mentions,
 * Enter (or ⌘/Ctrl+Enter, per `submitMode`) to send and Shift+Enter for a new
 * line, pasted files as attachments, and the send key on an empty composer to
 * send the next queued prompt now.
 */
export const KiloLexicalComposerInput: FC<KiloLexicalComposerInputProps> = ({
	ref,
	formatter,
	placeholder = "Send a message or / for commands…",
	disabled = false,
	cancelOnEscape,
	submitMode,
	onKeyDown,
	onEnter,
	style,
}) => {
	const editorGeneration = useEditorGeneration();
	const slowToOpen = useSlowToOpen();
	// Cached on `ref`, so a re-render doesn't detach and re-attach it (and set the label again).
	const attachInput = (node: HTMLDivElement | null) => {
		if (typeof ref === "function") ref(node);
		else if (ref) ref.current = node;
		node?.querySelector("[contenteditable]")?.setAttribute("aria-label", "Message input");
	};
	return (
		<LexicalComposerInput
			key={editorGeneration}
			ref={attachInput}
			formatter={formatter}
			directiveChip={KiloDirectiveChip}
			placeholder={slowToOpen ? "Loading chat…" : placeholder}
			cancelOnEscape={cancelOnEscape}
			submitMode={submitMode}
			aria-label="Message input"
			aria-busy={slowToOpen || undefined}
			onKeyDown={onKeyDown}
			className={cn(
				"aui-composer-input caret-foreground max-h-32 w-full bg-transparent px-1 pt-0 pb-1 text-sm",
				disabled && "pointer-events-none cursor-not-allowed opacity-60",
			)}
			style={style}
		>
			<LexicalInputAria label="Message input" />
			<PlaceholderThreadLockPlugin />
			<AttachmentPastePlugin />
			<SteerQueueOnEnterPlugin disabled={disabled} submitMode={submitMode} />
			<QueueEnterWhileRunningPlugin submitMode={submitMode} />
			{onEnter ? <EnterOverridePlugin onEnter={onEnter} submitMode={submitMode} /> : null}
		</LexicalComposerInput>
	);
};

/**
 * Counts the times the composer is shown again after being hidden, e.g. in a
 * kept work session under a hidden `Activity`, to key a new Lexical editor
 * each time. Hiding runs effect cleanups, and LexicalExtensionComposer's
 * disposes its editor for good: the editor is built once, in a `useMemo`, so
 * showing the composer again would reuse it without the extensions dispose
 * unregistered (text insertion into an empty composer, select all, undo).
 * The new editor takes the composer's text from SyncPlugin.
 */
function useEditorGeneration(): number {
	const [generation, setGeneration] = useState(0);
	const disposed = useRef(false);
	useLayoutEffect(() => {
		// Lexical skips disposing on StrictMode's synchronous unmount and remount,
		// disposing only once a microtask has passed since mounting; so does this.
		let settled = false;
		queueMicrotask(() => {
			settled = true;
		});
		if (disposed.current) {
			disposed.current = false;
			setGeneration((value) => value + 1);
		}
		return () => {
			if (settled) disposed.current = true;
		};
	}, []);
	return generation;
}

function LexicalInputAria({ label }: { label: string }) {
	const [editor] = useLexicalComposerContext();
	useEffect(
		() =>
			editor.registerRootListener((root) => {
				root?.setAttribute("aria-label", label);
				root?.setAttribute("data-qa-id", "kilo-composer-input");
			}),
		[editor, label],
	);
	return null;
}

/**
 * Whether the runtime shows assistant-ui's empty placeholder thread instead of
 * a real one. Only the placeholder has no extras: every real thread, a draft
 * included, carries its message queue controls, given by the `messageQueue`
 * with `userControls` that use-chat-runtime passes react-opencode.
 */
const showsPlaceholderThread = (s: AssistantState) => s.thread.extras === undefined;

const SLOW_TO_OPEN_DELAY_MS = 400;

/**
 * Whether the placeholder thread has been shown long enough to say so. Most
 * chats replace it within a frame, where a "Loading chat…" would only flash.
 */
function useSlowToOpen(): boolean {
	const opening = useAuiState(showsPlaceholderThread);
	const [slow, setSlow] = useState(false);
	if (!opening && slow) setSlow(false);
	useEffect(() => {
		if (!opening || slow) return;
		const timeoutId = window.setTimeout(() => setSlow(true), SLOW_TO_OPEN_DELAY_MS);
		return () => window.clearTimeout(timeoutId);
	}, [opening, slow]);
	return opening && slow;
}

/**
 * Keeps the editor read-only while the runtime shows assistant-ui's empty
 * placeholder thread, as it does until an opened chat's thread runtime is
 * attached (seconds on a server still starting). The placeholder's composer
 * throws on every edit, and SyncPlugin pushes each keystroke into it from a
 * Lexical listener, where nothing catches the error.
 *
 * LexicalComposerInput sets the editor's editable state from its own rule
 * (thread disabled, dictation blocking input) first, so this repeats that rule
 * and has the last word; recheck it when upgrading @assistant-ui/react-lexical.
 */
function PlaceholderThreadLockPlugin() {
	const [editor] = useLexicalComposerContext();
	const editable = useAuiState(
		(s) =>
			!showsPlaceholderThread(s) && !s.thread.isDisabled && !s.composer.dictation?.inputDisabled,
	);
	useEffect(() => {
		editor.setEditable(editable);
	}, [editor, editable]);
	return null;
}

// LexicalComposerInput has no equivalent of ComposerPrimitive.Input's
// addAttachmentOnPaste, so pasted files must be intercepted here. Runs at HIGH
// priority, ahead of PlainTextPlugin's EDITOR-priority text insertion; returning
// true plus preventDefault suppresses both text insertion and the follow-up
// beforeinput insertFromPaste dispatch.
function AttachmentPastePlugin() {
	const [editor] = useLexicalComposerContext();
	const aui = useAui();

	useEffect(() => {
		return editor.registerCommand(
			PASTE_COMMAND,
			(event) => {
				const data =
					event instanceof ClipboardEvent
						? event.clipboardData
						: event instanceof InputEvent
							? event.dataTransfer
							: null;
				const files = Array.from(data?.files ?? []);
				if (!aui.thread.getState().capabilities.attachments || files.length === 0) {
					return false;
				}
				event.preventDefault();
				for (const file of files) {
					void aui.composer.addAttachment(file).catch(() => {
						// The composer runtime emits composer.attachmentAddError before rejecting.
					});
				}
				return true;
			},
			COMMAND_PRIORITY_HIGH,
		);
	}, [aui, editor]);

	return null;
}

// With an empty composer and a non-empty queue, the send key steers the top queued
// message (same as its "Send now" button). Must run at CRITICAL priority: the
// built-in HIGH handler preventDefaults Enter on an empty composer when idle,
// so a LOW-priority handler would never see the idle case.
function SteerQueueOnEnterPlugin({
	disabled,
	submitMode,
}: {
	disabled: boolean;
	submitMode: SubmitMode | undefined;
}) {
	const [editor] = useLexicalComposerContext();
	const aui = useAui();
	const canQueue = useAuiState((s) => s.thread.capabilities.queue);

	useEffect(() => {
		return editor.registerCommand(
			KEY_ENTER_COMMAND,
			(event) => {
				if (disabled || !canQueue || !isSendEnter(event, submitMode)) return false;
				const composer = aui.composer.getState();
				if (!composer.isEmpty || composer.queue.length === 0) return false;
				event.preventDefault();
				aui.composer.queueItem({ index: 0 }).move({ lane: "steer", insertAfter: null });
				return true;
			},
			COMMAND_PRIORITY_CRITICAL,
		);
	}, [aui, canQueue, disabled, editor, submitMode]);

	return null;
}

function EnterOverridePlugin({
	onEnter,
	submitMode,
}: {
	onEnter: () => boolean;
	submitMode: SubmitMode | undefined;
}) {
	const [editor] = useLexicalComposerContext();
	const latest = useLatestRef(onEnter);
	useEffect(
		() =>
			editor.registerCommand(
				KEY_ENTER_COMMAND,
				(event) => {
					if (!isSendEnter(event, submitMode) || !latest.current()) return false;
					event.preventDefault();
					return true;
				},
				COMMAND_PRIORITY_CRITICAL,
			),
		[editor, latest, submitMode],
	);
	return null;
}

function QueueEnterWhileRunningPlugin({ submitMode }: { submitMode: SubmitMode | undefined }) {
	const [editor] = useLexicalComposerContext();
	const aui = useAui();
	const canQueue = useAuiState((s) => s.thread.capabilities.queue);

	useEffect(() => {
		return editor.registerCommand(
			KEY_ENTER_COMMAND,
			(event) => {
				if (!isSendEnter(event, submitMode)) return false;
				if (!canQueue || !aui.thread.getState().isRunning) return false;
				if (aui.composer.getState().isEmpty) return false;
				event.preventDefault();
				aui.composer.send();
				return true;
			},
			COMMAND_PRIORITY_LOW,
		);
	}, [aui, canQueue, editor, submitMode]);

	return null;
}
