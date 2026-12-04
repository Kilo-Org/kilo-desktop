import type { SessionMessageInfo } from "@kilocode/client";
import {
	CheckIcon,
	ChevronDownIcon,
	ChevronRightIcon,
	CircleCheckIcon,
	CopyIcon,
	DownloadIcon,
	EllipsisIcon,
} from "lucide-react";
import {
	createContext,
	memo,
	useContext,
	useEffect,
	useRef,
	useState,
	type FC,
	type PropsWithChildren,
	type ReactNode,
} from "react";

import type { DomainObjectState } from "@kilo-desktop/kernel";
import { useDomainObjectState } from "@kilo-desktop/kernel/web";
import { Chats, KiloAccount } from "@kilo-desktop/plugin-core/contracts";
import { Bubble, BubbleContent } from "@kilo-desktop/ui/components/bubble";
import { Button } from "@kilo-desktop/ui/components/button";
import {
	Collapsible,
	CollapsibleContent,
	CollapsibleTrigger,
} from "@kilo-desktop/ui/components/collapsible";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@kilo-desktop/ui/components/dropdown-menu";
import { Marker, MarkerContent } from "@kilo-desktop/ui/components/marker";
import { Message, MessageContent } from "@kilo-desktop/ui/components/message";
import { toast } from "@kilo-desktop/ui/components/sonner";
import { Spinner } from "@kilo-desktop/ui/components/spinner";
import { cn } from "@kilo-desktop/ui/lib/utils";

import { useIsAfterPendingBoundary } from "../checkpoints/checkpoint-revert";
import { retryFailedPrompt } from "../checkpoints/retry-failed-prompt";
import { retryFailedTurn } from "../checkpoints/retry-failed-turn";
import { useRevertPending } from "../checkpoints/revert-pending";
import { RevertToHereButton } from "../checkpoints/revert-to-here-button";
import { ForkFromHereButton } from "../fork/fork-from-here-button";
import { HtmlRenderPart } from "../html-render/HtmlRenderToolUI";
import { usePendingInteractions } from "../interactions/PendingInteractionsContext";
import { TurnSavedImages, ToolImageAttachments } from "../media/message-media";
import { useChatActions } from "../runtime/chat-actions";
import { useChatConnection } from "../runtime/chat-connection";
import { isChatSessionRunning } from "../runtime/store/chat-store";
import { useChatSessionId } from "../runtime/store/chat-session";
import { useChatStore, useMessage, useSessionSlice } from "../runtime/store/hooks";
import type { OutboxEntry } from "../runtime/store/types";
import { useOptionalChatModelSelection } from "../selection/ChatModelSelectionContext";
import { isKiloGatewayProvider } from "../selection/model-catalog";
import { useKiloSignIn } from "../selection/use-kilo-sign-in";
import { useDelegationRevealNonce } from "../subagents/delegation-reveal-store";
import { useSubagentActivity } from "../subagents/SubagentActivityContext";
import type { PartRef } from "../timeline/timeline-parts";
import type {
	CompactionRow,
	ErrorRow,
	FoldedRow,
	HoistedPartRow,
	TurnWorkFoldRow,
	UserMessageRow,
} from "../timeline/timeline-rows";
import type { TranscriptItem, TurnEndItem } from "../timeline/transcript-items";
import { turnPhaseOf, viewTurnPhase } from "../timeline/turn-phase-machine";
import {
	ActivityGroup,
	ManualDisclosureProvider,
	useHasOpenManualDisclosure,
} from "../tools/activity-group";
import { DelegationGroup } from "../tools/delegation-group";
import { toolCallProps } from "../tools/tool-call";
import { TurnWorkFoldContext } from "../tools/turn-work-fold-context";
import { outboxFiles, UserMessageAttachments, userMessageFiles } from "./attachment";
import { chatErrorHint, displayChatError, isKiloSignInError } from "./chat-error";
import { MarkdownText } from "./markdown-text";
import { ToolCallRef } from "./tool-call-row";
import { TooltipIconButton } from "./tooltip-icon-button";
import {
	TurnScopeContext,
	usePart,
	useTurnMessages,
	useTurnScope,
	type TurnScope,
} from "./transcript-hooks";
import { useShellCopyText } from "./use-shell-copy-text";
import {
	AssistantWorkingIndicator,
	formatTurnDuration,
	TurnWorkHeader,
	turnStartedAt,
} from "./working-indicator";

/*
 * One transcript item (a timeline row, or a turn's live header and end) as
 * the transcript's scroller renders it. Every row reads what it shows from
 * the window's `ChatStore` by id, so a streamed token re-renders only the
 * row whose part changed.
 */

/** Turns this transcript has seen live, so a turn's fold animates closed only as it settles. */
const LiveTurnsContext = createContext<Set<string> | null>(null);

export const LiveTurnsProvider: FC<PropsWithChildren> = ({ children }) => {
	const [seen] = useState(() => new Set<string>());
	return <LiveTurnsContext.Provider value={seen}>{children}</LiveTurnsContext.Provider>;
};

export interface TranscriptRowProps {
	readonly item: TranscriptItem;
	readonly scope: TurnScope;
	/** It is the first turn loaded (no fork from before it). */
	readonly first: boolean;
}

/** One transcript item, under its turn's scope. */
export const TranscriptRow = memo(function TranscriptRow({
	item,
	scope,
	first,
}: TranscriptRowProps) {
	return (
		<TurnScopeContext.Provider value={scope}>
			<ManualDisclosureProvider scope={item.key}>
				<DimmedAfterRevert messageId={item.turnId}>
					<RowContent item={item} first={first} />
				</DimmedAfterRevert>
			</ManualDisclosureProvider>
		</TurnScopeContext.Provider>
	);
});

/** Dims while a revert is in flight from a boundary at or before this turn. */
const DimmedAfterRevert: FC<PropsWithChildren<{ messageId: string }>> = ({
	messageId,
	children,
}) => {
	const dimmed = useIsAfterPendingBoundary(useRevertPending().pendingId, messageId);
	return (
		<div
			className={cn(
				"transition-opacity duration-150",
				dimmed ? "pointer-events-none opacity-50" : undefined,
			)}
		>
			{children}
		</div>
	);
};

const RowContent: FC<{ item: TranscriptItem; first: boolean }> = ({ item, first }) => {
	switch (item.type) {
		case "UserMessage":
			return <UserMessage row={item} first={first} />;
		case "TurnWorking":
			return <TurnWorking />;
		case "TurnEnd":
			return <TurnEnd item={item} />;
		case "TurnWorkFold":
			return <TurnWorkFold row={item} />;
		case "HoistedPart":
			return (
				<AssistantRow>
					<HoistedPart row={item} />
				</AssistantRow>
			);
		case "Error":
			return (
				<AssistantRow>
					<TurnError row={item} />
				</AssistantRow>
			);
		case "Compaction":
			return <Compaction row={item} />;
		case "TurnDivider":
			return <div aria-hidden className="h-6" data-slot="turn-divider" />;
		default:
			return (
				<AssistantRow>
					<FoldedRowContent row={item} />
				</AssistantRow>
			);
	}
};

/** The assistant column a turn's rows render in. */
const AssistantRow: FC<PropsWithChildren> = ({ children }) => (
	<div
		data-role="assistant"
		data-slot="assistant-row"
		className="text-foreground px-2 leading-relaxed wrap-break-word"
	>
		{children}
	</div>
);

/** A row that folds once its turn settles. */
const FoldedRowContent: FC<{ row: FoldedRow }> = ({ row }) => {
	switch (row.type) {
		case "ActivityGroup":
			return <ActivityGroup row={row} />;
		case "DelegationGroup":
			return <DelegationGroup row={row} />;
		case "AssistantText":
			return <AssistantText partRef={row.ref} rowKey={row.key} />;
		case "StandaloneTool":
			return <ToolCallRef partRef={row.ref} />;
	}
};

const AssistantText = memo(function AssistantText({
	partRef,
	rowKey,
}: {
	partRef: PartRef;
	rowKey: string;
}) {
	const part = usePart(partRef);
	const { streamingTextKey } = useTurnScope();
	if (part?.type !== "text") return null;
	return <MarkdownText text={part.text} streaming={streamingTextKey === rowKey} />;
});

const HoistedPart: FC<{ row: HoistedPartRow }> = ({ row }) => {
	const part = usePart(row.ref);
	const { live } = useTurnScope();
	if (part?.type !== "tool") return null;
	if (row.content === "images") return <ToolImageAttachments tool={part} hoisted />;
	const props = toolCallProps(part, { live, waiting: false });
	return (
		<HtmlRenderPart
			toolCallId={props.toolCallId}
			args={props.args}
			status={props.status}
			result={props.result}
		/>
	);
};

// --- User messages ---

const NO_OUTBOX: OutboxEntry | undefined = undefined;

const UserMessage = memo(function UserMessage({
	row,
	first,
}: {
	row: UserMessageRow;
	first: boolean;
}) {
	const sessionId = useChatSessionId();
	const message = useMessage(sessionId, row.messageID);
	const outbox = useSessionSlice(
		sessionId,
		(session) =>
			row.outbox
				? session.outbox.find((entry) => entry.clientId === row.outbox!.clientId)
				: NO_OUTBOX,
		NO_OUTBOX,
	);
	const running = useSessionSlice(sessionId, isChatSessionRunning, false);
	const { latest } = useTurnScope();
	const user = message?.type === "user" ? message : undefined;
	const text = user
		? user.text
		: (outbox?.parts ?? []).flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
	const files = user
		? userMessageFiles(user)
		: outbox
			? outboxFiles(outbox.clientId, outbox.parts)
			: [];
	const pending = row.outbox !== undefined;
	// Stays in the DOM so the bubble never reflows; hover fades it in.
	const revealOnHover = running || !latest;

	return (
		<Message
			align="end"
			data-slot="user-message"
			data-role="user"
			className="group/user-message px-2"
		>
			<MessageContent className="w-full items-end gap-2">
				{files.length > 0 ? <UserMessageAttachments files={files} /> : null}
				<div className="relative w-fit max-w-full min-w-0 self-end pb-7">
					{text ? (
						<Bubble variant="muted" align="end" className="max-w-full">
							<BubbleContent className="bg-pane-raised text-foreground px-4 whitespace-pre-wrap">
								{text}
							</BubbleContent>
						</Bubble>
					) : null}
					{row.outbox?.status === "failed" ? (
						<p
							className="text-destructive mt-1 text-end text-xs"
							data-qa-id="kilo-user-message-failed"
						>
							Not sent
						</p>
					) : null}
					<div
						data-slot="user-action-bar"
						className={cn(
							// Fades in, hides at once: when a new prompt is sent the scroller moves
							// this turn up past the viewport's top, and a fade-out showed it going.
							"text-muted-foreground absolute right-0 bottom-0 flex justify-end gap-1 transition-opacity duration-0",
							pending
								? "pointer-events-none opacity-0"
								: revealOnHover
									? "pointer-events-none opacity-0 group-focus-within/user-message:pointer-events-auto group-focus-within/user-message:opacity-100 group-focus-within/user-message:duration-200 group-hover/user-message:pointer-events-auto group-hover/user-message:opacity-100 group-hover/user-message:duration-200"
									: "opacity-100 duration-200",
						)}
					>
						{pending ? null : (
							<>
								<RevertToHereButton messageId={row.messageID} />
								<ForkFromHereButton messageId={row.messageID} first={first} />
							</>
						)}
						<CopyButton text={text} />
					</div>
				</div>
			</MessageContent>
		</Message>
	);
});

const COPIED_MS = 3_000;

const CopyButton: FC<{ text: string }> = ({ text }) => {
	const copyToClipboard = useShellCopyText();
	const [copied, setCopied] = useState(false);
	useEffect(() => {
		if (!copied) return;
		const timer = setTimeout(() => setCopied(false), COPIED_MS);
		return () => clearTimeout(timer);
	}, [copied]);
	const copy = () => {
		if (!text) return;
		void Promise.resolve(copyToClipboard(text)).then(() => setCopied(true));
	};
	return (
		<TooltipIconButton
			tooltip="Copy"
			disabled={!text}
			onClick={copy}
			data-qa-id="chat-message-copy"
		>
			{copied ? (
				<CheckIcon className="animate-in zoom-in-50 fade-in size-3.5 duration-200 ease-out" />
			) : (
				<CopyIcon className="animate-in zoom-in-75 fade-in size-3.5 duration-150" />
			)}
		</TooltipIconButton>
	);
};

// --- A turn's live header and end ---

const TurnWorking: FC = () => {
	const messages = useTurnMessages();
	const { turnId } = useTurnScope();
	const seen = useContext(LiveTurnsContext);
	useEffect(() => {
		seen?.add(turnId);
	}, [seen, turnId]);
	return (
		<AssistantRow>
			<TurnWorkHeader startedAt={turnStartedAt(messages)} />
		</AssistantRow>
	);
};

/** A turn's answer text, as copy and export take it. */
export function turnAnswerText(messages: readonly SessionMessageInfo[]): string {
	return messages
		.flatMap((message) =>
			message.type === "assistant"
				? message.content.flatMap((item) =>
						item.type === "text" && item.text.trim() ? [item.text] : [],
					)
				: [],
		)
		.join("\n\n");
}

function downloadMarkdown(text: string, turnId: string): void {
	const url = URL.createObjectURL(new Blob([text], { type: "text/markdown" }));
	const anchor = document.createElement("a");
	anchor.href = url;
	anchor.download = `message-${turnId}.md`;
	anchor.click();
	URL.revokeObjectURL(url);
}

const TurnEnd = memo(function TurnEnd({ item }: { item: TurnEndItem }) {
	const messages = useTurnMessages();
	const pendingInteractions = usePendingInteractions();
	const { hasActiveSubagents } = useSubagentActivity();
	const { latest } = useTurnScope();
	const text = turnAnswerText(messages);
	const phase = viewTurnPhase(
		turnPhaseOf({
			live: item.live,
			messages,
			pendingUserInteractions:
				pendingInteractions.questions.length + pendingInteractions.permissions.length,
			activeSubagents: hasActiveSubagents,
		}),
	);
	const showsActions = !item.live && item.answered;
	return (
		<AssistantRow>
			{item.live ? null : <TurnSavedImages messages={messages} />}
			{item.live ? (
				// Over the footer once the turn has output, so the turn's end doesn't
				// shrink the row (and, pinned to the end, drop the whole transcript).
				<AssistantWorkingIndicator overlay={item.answered} active={phase.showsWorkingIndicator} />
			) : null}
			<div
				data-slot="assistant-message-footer"
				// The row above already leaves the transcript's row gap.
				className="flex min-h-7.5 items-center pt-0.5"
				aria-hidden={!showsActions || undefined}
			>
				{showsActions ? (
					<div
						data-slot="assistant-action-bar"
						className={cn(
							// Fades in, hides at once (see the user message's action bar).
							"text-muted-foreground -ms-1 flex gap-1 transition-opacity duration-0",
							latest
								? "opacity-100 duration-200"
								: "opacity-0 focus-within:opacity-100 focus-within:duration-200 hover:opacity-100 hover:duration-200",
						)}
					>
						<CopyButton text={text} />
						<DropdownMenu>
							<DropdownMenuTrigger
								render={
									<Button
										variant="ghost"
										size="icon"
										aria-label="More"
										className="data-popup-open:bg-muted size-6 p-1 active:scale-90"
									/>
								}
							>
								<EllipsisIcon className="size-3.5" />
							</DropdownMenuTrigger>
							<DropdownMenuContent side="bottom" align="start">
								<DropdownMenuItem
									disabled={!text}
									onClick={() => downloadMarkdown(text, item.turnId)}
								>
									<DownloadIcon />
									Export as Markdown
								</DropdownMenuItem>
							</DropdownMenuContent>
						</DropdownMenu>
					</div>
				) : null}
			</div>
		</AssistantRow>
	);
});

// --- A settled turn's fold ---

const turnSummaryLabel = (interrupted: boolean, duration: string | null) =>
	interrupted
		? duration
			? `You stopped after ${duration}`
			: "You stopped this response"
		: duration
			? `Worked for ${duration}`
			: "Worked";

/** Mounts as the turn settles, so a turn with no recorded end is timed to then. */
const SettledTurnSummaryLabel: FC<{
	interrupted: boolean;
	startedAt: number;
	completedAt: number | undefined;
}> = ({ interrupted, startedAt, completedAt }) => {
	const [settledAt] = useState(() => Date.now());
	return turnSummaryLabel(
		interrupted,
		formatTurnDuration(Math.max(0, (completedAt ?? settledAt) - startedAt)),
	);
};

/** A settled turn's work, folded under "Worked for 12s" above its final reply. */
const TurnWorkFold = memo(function TurnWorkFold({ row }: { row: TurnWorkFoldRow }) {
	const seen = useContext(LiveTurnsContext);
	// The turn settled while this transcript watched it: show its work, then fold it.
	const [animateCollapse] = useState(() => seen?.has(row.turnId) === true);
	useEffect(() => {
		if (animateCollapse) seen?.delete(row.turnId);
	}, [animateCollapse, row.turnId, seen]);
	const hasOpenManualDisclosure = useHasOpenManualDisclosure();
	const [open, setOpen] = useState(animateCollapse || hasOpenManualDisclosure);
	const pendingCollapse = useRef(animateCollapse);
	const delegationIds = row.children.flatMap((child) =>
		child.type === "DelegationGroup" ? child.refs.map((ref) => ref.partID) : [],
	);
	const revealNonce = useDelegationRevealNonce(delegationIds);
	// A reveal outranks the end-of-turn collapse, even one already scheduled.
	const [seenRevealNonce, setSeenRevealNonce] = useState<number | null>(null);
	if (revealNonce !== seenRevealNonce) {
		setSeenRevealNonce(revealNonce);
		if (revealNonce !== null) setOpen(true);
	}
	useEffect(() => {
		if (revealNonce !== null) pendingCollapse.current = false;
	}, [revealNonce]);
	useEffect(() => {
		if (!pendingCollapse.current) return;
		if (hasOpenManualDisclosure) {
			pendingCollapse.current = false;
			return;
		}
		const frameId = window.requestAnimationFrame(() => {
			if (!pendingCollapse.current) return;
			pendingCollapse.current = false;
			setOpen(false);
		});
		return () => window.cancelAnimationFrame(frameId);
	}, [hasOpenManualDisclosure]);

	return (
		<AssistantRow>
			<Collapsible
				open={open}
				onOpenChange={setOpen}
				className="mb-3 w-full pt-1"
				data-qa-id="kilo-turn-work"
			>
				<Marker
					variant="border"
					render={<CollapsibleTrigger />}
					className="hover:text-foreground border-border-subtle gap-1 pt-1 pb-3 text-xs transition-colors"
					data-qa-id="kilo-turn-work-toggle"
				>
					<MarkerContent>
						<SettledTurnSummaryLabel
							interrupted={row.interrupted}
							startedAt={row.startedAt}
							completedAt={row.completedAt}
						/>
					</MarkerContent>
					{open ? (
						<ChevronDownIcon aria-hidden className="size-3.5" />
					) : (
						<ChevronRightIcon aria-hidden className="size-3.5" />
					)}
				</Marker>
				<CollapsibleContent className="h-(--collapsible-panel-height) overflow-hidden transition-[height] duration-200 ease-[cubic-bezier(0.32,0.72,0,1)] data-[ending-style]:h-0 data-[starting-style]:h-0 motion-reduce:transition-none">
					<div className="flex flex-col gap-4 pt-2 pb-1">
						<TurnWorkFoldContext.Provider value>
							{row.children.map((child) => (
								<FoldedRowContent key={child.key} row={child} />
							))}
						</TurnWorkFoldContext.Provider>
					</div>
				</CollapsibleContent>
			</Collapsible>
		</AssistantRow>
	);
});

// --- Errors and compaction ---

const selectAuthenticated = (state: DomainObjectState<typeof KiloAccount>) => state.signedIn;
const selectConnectionUnavailable = (state: DomainObjectState<typeof KiloAccount>) =>
	state.connection === "unavailable";
const selectSigningIn = (state: DomainObjectState<typeof KiloAccount>) =>
	state.deviceSignIn.status === "initiating" || state.deviceSignIn.status === "waiting";

const TurnError: FC<{ row: ErrorRow }> = ({ row }) =>
	row.outcome === "interrupted" ? <TurnStoppedNote /> : <KiloMessageErrorBanner text={row.text} />;

/**
 * Says a turn was stopped when it has no work fold to carry that label, e.g.
 * a stop before any output or while only text was streaming.
 */
const TurnStoppedNote: FC = () => {
	const messages = useTurnMessages();
	const steps = messages.filter((message) => message.type === "assistant");
	const last = steps.at(-1);
	return (
		<Marker className="mt-2 text-xs" data-qa-id="kilo-turn-stopped">
			<MarkerContent>
				{messages.length > 0 ? (
					<SettledTurnSummaryLabel
						interrupted
						startedAt={turnStartedAt(messages)}
						completedAt={last?.type === "assistant" ? last.time.completed : undefined}
					/>
				) : (
					turnSummaryLabel(true, null)
				)}
			</MarkerContent>
		</Marker>
	);
};

/**
 * A turn's error. A Kilo Gateway model refused while signed out offers
 * Connect; once signed in, the refused prompt can be retried in place.
 */
const KiloMessageErrorBanner: FC<{ text: string | undefined }> = ({ text }) => {
	const sessionId = useChatSessionId();
	const store = useChatStore();
	const actions = useChatActions();
	const { connection } = useChatConnection();
	const { turnId, latest } = useTurnScope();
	const model = useOptionalChatModelSelection()?.model;
	const authenticated = useDomainObjectState(KiloAccount, selectAuthenticated) ?? null;
	const connectionUnavailable =
		useDomainObjectState(KiloAccount, selectConnectionUnavailable) ?? true;
	const signingIn = useDomainObjectState(KiloAccount, selectSigningIn) ?? false;
	const { signIn } = useKiloSignIn();
	const isKiloModel = model !== undefined && isKiloGatewayProvider({ id: model.providerID });
	const offerSignIn = isKiloModel && !connectionUnavailable && authenticated === false;
	const signedIn = authenticated === true && isKiloSignInError(text);
	const retrying = useRef(false);

	const retry = () => {
		if (retrying.current || !store || !sessionId) return;
		retrying.current = true;
		void retryFailedPrompt({
			messages: store.getSession(sessionId)?.messages ?? [],
			failedMessageId: turnId,
			...(connection
				? {
						retry: (userMessageId: string) =>
							retryFailedTurn({
								connection,
								sessionID: sessionId,
								messageID: userMessageId,
								...(model ? { model } : {}),
							}),
					}
				: {}),
			append: (prompt: string) => {
				void actions?.sendText(prompt);
			},
		})
			.catch(() => {
				toast.error("Could not retry the prompt");
			})
			.finally(() => {
				retrying.current = false;
			});
	};

	if (signedIn) {
		return (
			<div
				role="status"
				className="border-border bg-background mt-2 flex items-center justify-between gap-3 rounded-md border p-3 text-sm"
				data-qa-id="kilo-message-error-signed-in"
			>
				<span className="flex min-w-0 items-center gap-2">
					<CircleCheckIcon className="text-primary-ink size-4 shrink-0" />
					<span>You&rsquo;re signed in to Kilo.</span>
				</span>
				{latest ? (
					<Button type="button" size="sm" onClick={retry} data-qa-id="kilo-message-error-retry">
						Retry
					</Button>
				) : null}
			</div>
		);
	}

	const hint = chatErrorHint(text);
	return (
		<div
			role="alert"
			className="border-border bg-background mt-2 flex items-center justify-between gap-3 rounded-md border p-3 text-sm"
			data-qa-id="chat-message-error"
		>
			<span className="flex min-w-0 flex-1 flex-col gap-0.5">
				<span className="text-destructive line-clamp-2">{displayChatError(text)}</span>
				{hint ? <span className="text-muted-foreground">{hint}</span> : null}
			</span>
			{offerSignIn ? (
				<Button
					type="button"
					size="sm"
					variant="outline"
					onClick={signIn}
					disabled={signingIn}
					data-qa-id="kilo-message-error-signin"
				>
					{signingIn ? <Spinner data-icon="inline-start" aria-hidden="true" /> : null}
					{signingIn ? "Connecting…" : "Connect"}
				</Button>
			) : null}
		</div>
	);
};

/**
 * The chat's last turn failed before Kilo replied (e.g. it refused the model),
 * so no reply carries the error: it is shown after the prompt instead.
 */
export const UnansweredTurnError: FC = () => {
	const sessionId = useChatSessionId();
	const error = useDomainObjectState(Chats, (state) =>
		sessionId ? state.chats[sessionId]?.activity.lastError : undefined,
	);
	const unanswered = useSessionSlice(
		sessionId,
		(session) => !isChatSessionRunning(session) && session.messages.at(-1)?.type === "user",
		false,
	);
	const model = useOptionalChatModelSelection()?.model;
	const authenticated = useDomainObjectState(KiloAccount, selectAuthenticated) ?? null;
	const connectionUnavailable =
		useDomainObjectState(KiloAccount, selectConnectionUnavailable) ?? true;
	const signingIn = useDomainObjectState(KiloAccount, selectSigningIn) ?? false;
	const { signIn } = useKiloSignIn();
	if (!unanswered || !error) return null;
	const hint = chatErrorHint(error.message);
	const isKiloModel = model !== undefined && isKiloGatewayProvider({ id: model.providerID });
	const offerSignIn = isKiloModel && !connectionUnavailable && authenticated === false;
	return (
		<div
			role="alert"
			className="border-border bg-background mt-2 flex items-center justify-between gap-3 rounded-md border p-3 text-sm"
			data-qa-id="chat-message-error"
		>
			<span className="flex min-w-0 flex-1 flex-col gap-0.5">
				<span className="text-destructive line-clamp-2">{displayChatError(error.message)}</span>
				{hint ? <span className="text-muted-foreground">{hint}</span> : null}
			</span>
			{offerSignIn ? (
				<Button
					type="button"
					size="sm"
					variant="outline"
					onClick={signIn}
					disabled={signingIn}
					data-qa-id="kilo-message-error-signin"
				>
					{signingIn ? <Spinner data-icon="inline-start" aria-hidden="true" /> : null}
					{signingIn ? "Connecting…" : "Connect"}
				</Button>
			) : null}
		</div>
	);
};

const COMPACTION_LABEL: Record<CompactionRow["status"], ReactNode> = {
	pending: "Compacting conversation…",
	running: "Compacting conversation…",
	completed: "Conversation compacted",
	failed: "Couldn't compact the conversation",
	"failed-to-send": "Couldn't compact the conversation",
} as Record<CompactionRow["status"], ReactNode>;

const Compaction: FC<{ row: CompactionRow }> = ({ row }) => (
	<Marker
		variant="separator"
		role="separator"
		data-qa-id="kilo-compaction"
		data-status={row.status}
		className="before:bg-border-subtle after:bg-border-subtle px-2 py-3 text-xs"
	>
		<MarkerContent>{COMPACTION_LABEL[row.status] ?? "Conversation compacted"}</MarkerContent>
	</Marker>
);
