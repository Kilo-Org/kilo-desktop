import {
	ArrowUpRightIcon,
	CircleAlertIcon,
	CircleCheckIcon,
	OctagonXIcon,
	PauseIcon,
} from "lucide-react";
import { useEffect, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";

import { BOARD_EVERYONE, type BoardMessage } from "@kilo-desktop/plugin-core/contracts";
import {
	Alert,
	AlertAction,
	AlertDescription,
	AlertTitle,
} from "@kilo-desktop/ui/components/alert";
import { Badge } from "@kilo-desktop/ui/components/badge";
import { Bubble, BubbleContent } from "@kilo-desktop/ui/components/bubble";
import { Button } from "@kilo-desktop/ui/components/button";
import { Card, CardContent, CardHeader, CardTitle } from "@kilo-desktop/ui/components/card";
import { MarkdownContent } from "@kilo-desktop/ui/components/markdown-content";
import { Marker, MarkerContent, MarkerIcon } from "@kilo-desktop/ui/components/marker";
import {
	Message,
	MessageAvatar,
	MessageContent,
	MessageHeader,
} from "@kilo-desktop/ui/components/message";
import { Tooltip, TooltipContent, TooltipTrigger } from "@kilo-desktop/ui/components/tooltip";
import type { MarkdownRendererExtension } from "@kilo-desktop/ui/lib/markdown-extension";
import { cn } from "@kilo-desktop/ui/lib/utils";

import { highlightExtension } from "./remark-highlight";
import { AgentAvatar } from "./swarm-parts";
import type { TeamMember } from "./swarm-team";
import { clockTime } from "./swarm-time";

/** A post's first line of text, without markdown marks. */
export function preview(body: string): string {
	const line = body.split("\n").find((candidate) => candidate.trim()) ?? "";
	return (
		line
			.replace(/^[#>*\-\s]+/, "")
			.replace(/[`*]/g, "")
			// Emphasis underscores sit at word edges; identifiers keep theirs (count_envs).
			.replace(/(^|\W)_+|_+(?=\W|$)/g, "$1")
			.trim()
	);
}

/** The tag a post that blocks someone carries; other types read from the prose. */
export function blockingTag(type: BoardMessage["type"]): string | undefined {
	if (type === "HOLD") return "Asked to wait";
	if (type === "VETO") return "Vetoed";
	return undefined;
}

const MARKDOWN_BLOCK_START = /^\s*(?:#{1,6}\s|>\s|[-*+]\s|\d+\.\s|```|~~~|\|)/;

const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function bodyStartsWithMention(body: string, name: string): boolean {
	return new RegExp(`^\\s*@${escapeRegex(name)}(?=$|[^\\w-])`, "i").test(body);
}

/**
 * One board message styled as a Paper v3 conversation bubble:
 * - Main agent messages sit right-aligned with no avatar (`Message align="end"` + `Bubble variant="secondary"`).
 * - Worker messages sit left-aligned with their monster avatar (`Message align="start"` + `Bubble variant="muted"`).
 * - Replies show an inline quoted preview inside the bubble; direct recipients render as coloured `@mentions`.
 * - Exact clock time appears in a Tooltip on hover rather than cluttering every header.
 */
export function BoardPost({
	message,
	isMain,
	fromName,
	toName,
	directRecipient,
	toTextClassName,
	color,
	senderDone,
	replyTarget,
	replyTargetSender,
	replyTargetNumber,
	query,
	unread,
	onJump,
	onJumpNumber,
	onOpenAgent,
	markdownExtensions,
}: {
	readonly message: BoardMessage;
	readonly isMain: boolean;
	readonly fromName: string;
	readonly toName: string;
	/** True when addressing a specific worker or the user (not broadcast or coordinator). */
	readonly directRecipient: boolean;
	readonly toTextClassName: string;
	readonly color: string;
	readonly senderDone: boolean;
	readonly replyTarget?: BoardMessage | undefined;
	readonly replyTargetSender?: string | undefined;
	readonly replyTargetNumber?: number | undefined;
	readonly query: string;
	readonly unread: boolean;
	readonly onJump: (messageId: string) => void;
	readonly onJumpNumber: (number: number) => void;
	readonly onOpenAgent?: ((chatId: string) => void) | undefined;
	readonly markdownExtensions?: readonly MarkdownRendererExtension[] | undefined;
}) {
	const blocking = blockingTag(message.type);
	const showDirectMention =
		directRecipient && !message.replyTo && !bodyStartsWithMention(message.body, toName);
	const canInlineMention = showDirectMention && !MARKDOWN_BLOCK_START.test(message.body);
	const markdownBody = canInlineMention ? `@${toName} ${message.body}` : message.body;

	const highlight = highlightExtension(query);
	const allExtensions = [...(markdownExtensions ?? []), ...(highlight ? [highlight] : [])];

	const openPostRef = (target: EventTarget | null) => {
		if (!(target instanceof HTMLElement)) return false;
		const chip = target.closest<HTMLElement>("[data-post-ref]");
		if (!chip?.dataset.postRef) return false;
		onJumpNumber(Number(chip.dataset.postRef));
		return true;
	};
	const onBodyClick = (event: MouseEvent) => {
		if (openPostRef(event.target)) event.preventDefault();
	};
	const onBodyKeyDown = (event: KeyboardEvent) => {
		if ((event.key === "Enter" || event.key === " ") && openPostRef(event.target)) {
			event.preventDefault();
		}
	};

	const exactTime = clockTime(message.timestamp);
	const [timeOpen, setTimeOpen] = useState(false);

	useEffect(() => {
		if (!timeOpen) return;
		const hide = () => setTimeOpen(false);
		window.addEventListener("scroll", hide, { capture: true, passive: true });
		return () => window.removeEventListener("scroll", hide, { capture: true });
	}, [timeOpen]);

	return (
		<li
			tabIndex={-1}
			className="group/post focus-visible:ring-ring rounded-xl outline-none focus-visible:ring-2"
			data-qa-id="swarm-board-message"
			data-message-id={message.id}
			data-type={message.type}
			data-from={isMain ? "main" : "worker"}
			data-recipient={message.to === BOARD_EVERYONE ? "everyone" : toName}
			data-new={unread || undefined}
		>
			<Message align={isMain ? "end" : "start"} className={isMain ? "pl-8" : "gap-2 pr-6"}>
				{!isMain ? (
					<MessageAvatar className="min-w-0 self-start overflow-visible bg-transparent">
						{onOpenAgent ? (
							<Button
								variant="ghost"
								size="icon-xs"
								className="size-6.5 rounded-full p-0 hover:bg-transparent"
								aria-label={`Open ${fromName}`}
								onClick={() => onOpenAgent(message.from)}
							>
								<AgentAvatar name={fromName} color={color} done={senderDone} />
							</Button>
						) : (
							<AgentAvatar name={fromName} color={color} done={senderDone} />
						)}
					</MessageAvatar>
				) : null}

				<MessageContent className="gap-1">
					<MessageHeader
						className={cn(
							"gap-1.5 px-0 text-xs font-semibold text-foreground",
							isMain && "justify-end",
						)}
					>
						{onOpenAgent ? (
							<Button
								variant="ghost"
								size="xs"
								className="text-foreground h-auto px-0 text-xs font-semibold hover:bg-transparent hover:underline"
								onClick={() => onOpenAgent(message.from)}
								data-qa-id="swarm-board-message-sender"
							>
								{fromName}
							</Button>
						) : (
							<span className="truncate" data-qa-id="swarm-board-message-sender">
								{fromName}
							</span>
						)}

						{blocking ? (
							<Badge
								variant={message.type === "VETO" ? "destructive" : "secondary"}
								className="h-4.5 gap-1 px-1.5 text-[11px] font-normal"
								data-qa-id="swarm-board-message-tag"
							>
								{message.type === "VETO" ? (
									<OctagonXIcon data-icon="inline-start" />
								) : (
									<PauseIcon data-icon="inline-start" className="fill-current" />
								)}
								{blocking}
							</Badge>
						) : null}
					</MessageHeader>

					<Tooltip open={timeOpen} onOpenChange={setTimeOpen}>
						<TooltipTrigger
							render={
								<Bubble
									variant={isMain ? "secondary" : "muted"}
									align={isMain ? "end" : "start"}
									className="max-w-full"
								/>
							}
						>
							<BubbleContent
								className={cn(
									"flex flex-col gap-1.5 rounded-2xl px-2.5 py-2 text-[13.5px] leading-5",
									isMain ? "rounded-tr-xs" : "rounded-tl-xs",
								)}
							>
								{message.replyTo ? (
									<ReplyQuote
										target={replyTarget}
										senderName={replyTargetSender}
										targetNumber={replyTargetNumber}
										onJump={onJump}
									/>
								) : null}

								<div
									className="flex flex-col gap-1"
									onClick={onBodyClick}
									onKeyDown={onBodyKeyDown}
								>
									{showDirectMention && !canInlineMention ? (
										<span
											className={cn("text-[13.5px] leading-5 font-medium", toTextClassName)}
											data-qa-id="swarm-board-mention"
										>
											@{toName}
										</span>
									) : null}
									<MarkdownContent
										text={markdownBody}
										className={cn(
											"text-[13.5px] leading-5",
											isMain ? "text-secondary-foreground" : "text-foreground/90",
											"[&_:not(pre)>code]:bg-transparent [&_:not(pre)>code]:p-0 [&_:not(pre)>code]:text-xs [&_:not(pre)>code]:text-foreground",
										)}
										{...(allExtensions.length ? { extensions: allExtensions } : {})}
									/>
									<span aria-hidden className="block h-px" data-read-message-id={message.id} />
								</div>
							</BubbleContent>
						</TooltipTrigger>
						<TooltipContent side={isMain ? "left" : "right"} align="start">
							{exactTime}
						</TooltipContent>
					</Tooltip>
				</MessageContent>
			</Message>
		</li>
	);
}

function ReplyQuote({
	target,
	senderName,
	targetNumber,
	onJump,
}: {
	readonly target?: BoardMessage | undefined;
	readonly senderName?: string | undefined;
	readonly targetNumber?: number | undefined;
	readonly onJump: (messageId: string) => void;
}) {
	if (!target) {
		return (
			<div
				className="border-border/80 text-muted-foreground border-l-2 py-0.5 ps-2 text-xs"
				data-qa-id="swarm-board-message-reply"
			>
				{targetNumber ? `Reply to #${targetNumber}` : "Reply"}
			</div>
		);
	}
	return (
		<Button
			variant="ghost"
			size="xs"
			className="border-border/80 h-auto w-full justify-start gap-1.5 rounded-none border-l-2 py-0.5 ps-2 pe-0 text-xs font-normal hover:bg-transparent"
			onClick={() => onJump(target.id)}
			data-qa-id="swarm-board-message-reply"
		>
			<span className="text-muted-foreground shrink-0">{senderName}</span>{" "}
			<span className="text-muted-foreground/70 min-w-0 truncate">{preview(target.body)}</span>
		</Button>
	);
}

/** A question or permission prompt from an agent, rendered in a shadcn Card docked at the bottom. */
export function NeedsYouItem({
	member,
	color,
	children,
}: {
	readonly member: Pick<TeamMember, "title" | "main">;
	readonly color: string;
	readonly children: ReactNode;
}) {
	const name = member.main ? "Main agent" : member.title;
	return (
		<Card size="sm" data-qa-id="swarm-board-needs-you">
			<CardHeader className="flex flex-row items-center gap-2 pb-1">
				<AgentAvatar name={name} color={color} size="sm" status="needs-you" />
				<CardTitle className="text-xs font-semibold">{name}</CardTitle>
				<Badge variant="secondary" className="ms-auto">
					Needs action
				</Badge>
			</CardHeader>
			<CardContent>{children}</CardContent>
		</Card>
	);
}

/** Centered time divider shown at conversation start and after a 10+ minute gap. */
export function TimeDivider({ label }: { readonly label: string }) {
	return (
		<li data-qa-id="swarm-board-time-divider">
			<Marker variant="separator" className="text-muted-foreground/70 text-[11px]">
				<MarkerContent>{label}</MarkerContent>
			</Marker>
		</li>
	);
}

/** Shown when a worker fails so the person sees the error in the feed and can open its pane. */
export function FailedAgentCard({
	member,
	editedFiles,
	onOpen,
	canOpen,
}: {
	readonly member: TeamMember;
	readonly editedFiles: readonly string[];
	readonly onOpen: () => void;
	readonly canOpen: boolean;
}) {
	return (
		<li data-qa-id="swarm-board-failed" data-chat-id={member.chatId}>
			<Alert variant="destructive">
				<CircleAlertIcon />
				<AlertTitle>{member.title} failed</AlertTitle>
				{member.error || editedFiles.length > 0 ? (
					<AlertDescription className="flex flex-col gap-1">
						{member.error ? <span>{member.error}</span> : null}
						{editedFiles.length > 0 ? (
							<span className="text-xs opacity-80">
								Touched {editedFiles.slice(0, 3).join(", ")}
								{editedFiles.length > 3 ? ` +${editedFiles.length - 3}` : ""}
							</span>
						) : null}
					</AlertDescription>
				) : null}
				{canOpen ? (
					<AlertAction>
						<Button
							variant="outline"
							size="xs"
							onClick={onOpen}
							data-qa-id="swarm-board-failed-open"
						>
							Open agent
							<ArrowUpRightIcon data-icon="inline-end" />
						</Button>
					</AlertAction>
				) : null}
			</Alert>
		</li>
	);
}

/** Marks where unread posts begin in the feed. */
export function NewPostsDivider({ count }: { readonly count: number }) {
	return (
		<li data-qa-id="swarm-board-new-divider">
			<Marker variant="separator" className="text-primary-ink text-xs font-medium">
				<MarkerContent>{count} new since you looked</MarkerContent>
			</Marker>
		</li>
	);
}

/** Marks the end of the conversation once every agent has stopped. */
export function SwarmDoneMarker({
	agents,
	elapsed,
}: {
	readonly agents: number;
	readonly elapsed?: string | undefined;
}) {
	return (
		<li className="pt-2" data-qa-id="swarm-board-done">
			<Marker variant="separator" className="text-xs">
				<MarkerIcon>
					<CircleCheckIcon />
				</MarkerIcon>
				<MarkerContent>
					<span className="text-foreground font-medium">Swarm done</span> · {agents}{" "}
					{agents === 1 ? "agent" : "agents"}
					{elapsed ? ` · ${elapsed}` : ""}
				</MarkerContent>
			</Marker>
		</li>
	);
}

/** Shown at the foot of the feed as a typing bubble for a working agent writing to the board. */
export function WritingIndicator({
	name,
	color,
}: {
	readonly name: string;
	readonly color: string;
}) {
	return (
		<li data-qa-id="swarm-board-writing">
			<Message align="start" className="gap-2 pr-6">
				<MessageAvatar className="min-w-0 self-start overflow-visible bg-transparent">
					<AgentAvatar name={name} color={color} />
				</MessageAvatar>
				<MessageContent className="gap-1">
					<MessageHeader className="text-foreground px-0 text-xs font-semibold">
						{name}
					</MessageHeader>
					<Bubble variant="muted" align="start">
						<BubbleContent className="flex items-center gap-1 rounded-2xl rounded-tl-xs px-3 py-2.5">
							<span
								aria-hidden
								className="bg-muted-foreground size-1.5 rounded-full motion-safe:animate-pulse"
							/>
							<span
								aria-hidden
								className="bg-muted-foreground/75 size-1.5 rounded-full [animation-delay:150ms] motion-safe:animate-pulse"
							/>
							<span
								aria-hidden
								className="bg-muted-foreground/50 size-1.5 rounded-full [animation-delay:300ms] motion-safe:animate-pulse"
							/>
							<span className="sr-only">{name} is writing</span>
						</BubbleContent>
					</Bubble>
				</MessageContent>
			</Message>
		</li>
	);
}
