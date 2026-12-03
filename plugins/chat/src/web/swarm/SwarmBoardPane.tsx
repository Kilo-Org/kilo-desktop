import {
	ArrowDownIcon,
	BellIcon,
	CheckIcon,
	CircleAlertIcon,
	CopyIcon,
	EllipsisIcon,
	MessageSquareIcon,
	MessagesSquareIcon,
	SquareIcon,
	Trash2Icon,
	XIcon,
} from "lucide-react";
import {
	useEffect,
	useEffectEvent,
	useLayoutEffect,
	useRef,
	useState,
	type FC,
	type ReactNode,
} from "react";

import { KernelTelemetry, type DomainObjectState } from "@kilo-desktop/kernel";
import { useDomainObject, useDomainObjectState } from "@kilo-desktop/kernel/web";
import { BOARD_EVERYONE, Chats, type BoardMessage } from "@kilo-desktop/plugin-core/contracts";
import {
	NotificationPreferences,
	Panes,
	type PaneProps,
} from "@kilo-desktop/plugin-work-sessions/contracts";
import { Alert, AlertDescription, AlertTitle } from "@kilo-desktop/ui/components/alert";
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@kilo-desktop/ui/components/alert-dialog";
import { Badge } from "@kilo-desktop/ui/components/badge";
import { Button } from "@kilo-desktop/ui/components/button";
import {
	DropdownMenu,
	DropdownMenuCheckboxItem,
	DropdownMenuContent,
	DropdownMenuGroup,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@kilo-desktop/ui/components/dropdown-menu";
import {
	Empty,
	EmptyContent,
	EmptyDescription,
	EmptyHeader,
	EmptyMedia,
	EmptyTitle,
} from "@kilo-desktop/ui/components/empty";
import { toast } from "@kilo-desktop/ui/components/sonner";
import { Spinner } from "@kilo-desktop/ui/components/spinner";
import {
	Tooltip,
	TooltipContent,
	TooltipProvider,
	TooltipTrigger,
} from "@kilo-desktop/ui/components/tooltip";
import { cn } from "@kilo-desktop/ui/lib/utils";

import {
	AGENT_PANE_KIND,
	CHAT_TELEMETRY_EVENTS,
	chatPaneObject,
	paneChatId,
	SUBAGENT_PANE_KIND,
	swarmPaneConversation,
	swarmPaneRootChatId,
	type ComposerFolder,
} from "../../contracts";
import { OpenCodePermissionCard } from "../interactions/opencode-permission-card";
import { OpenCodeQuestionQuestionnaire } from "../interactions/opencode-question-card";
import {
	PendingInteractionsProvider,
	usePendingInteractions,
} from "../interactions/PendingInteractionsContext";
import { ChatPaneOpeners } from "../panes/chat-pane-openers";
import { isPlanFollowupRequest } from "../plan/plan-followup";
import { ChatMirror, type ChatMirrorServices } from "../runtime/chat-mirror";
import { useOpenSubagentPane } from "../subagents/use-open-subagent-pane";
import { useChatMarkdownExtensions } from "../thread/chat-markdown";
import { useShellCopyText } from "../thread/use-shell-copy-text";
import { postNumbers } from "./board-feed";
import {
	boardMarkdown,
	EMPTY_FILTER,
	filterMessages,
	isBlocking,
	isFiltering,
	type BoardFilter,
} from "./board-insights";
import {
	BoardPost,
	FailedAgentCard,
	NeedsYouItem,
	NewPostsDivider,
	SwarmDoneMarker,
	TimeDivider,
	WritingIndicator,
} from "./board-posts";
import { BoardSearch, SEARCH_FROM_POSTS } from "./board-search";
import { mentionsExtension, type MentionTarget } from "./remark-mentions";
import { postRefsExtension } from "./remark-post-refs";
import { useBoardFilter, useSwarmBoardStore, type BoardFocus } from "./swarm-board-store";
import { MAIN_AGENT_COLOR } from "./swarm-colors";
import { SwarmFaces } from "./SwarmFaces";
import { monsterOf } from "./swarm-monsters";
import { AgentAvatar, type AvatarStatus } from "./swarm-parts";
import {
	isActive,
	memberStateLabel,
	orderWorkersByActivity,
	participantName,
	type TeamMember,
} from "./swarm-team";
import {
	clockTime,
	duration,
	sameLocalDay,
	shouldShowTimeDivider,
	timeDividerLabel,
	useNow,
} from "./swarm-time";
import { useAgentActivity } from "./use-agent-activity";
import { useSwarmBoard, type SwarmBoardView } from "./use-swarm-board";

/** The Swarm Board's tab icon: three agents, two above one. */
export const SwarmIcon: FC<{ className?: string }> = ({ className }) => (
	<svg
		viewBox="0 0 24 24"
		aria-hidden
		className={cn("size-4", className)}
		fill="none"
		stroke="currentColor"
		strokeWidth={1.8}
	>
		<circle cx="7" cy="8" r="2.5" />
		<circle cx="17" cy="8" r="2.5" />
		<circle cx="12" cy="17" r="2.5" />
	</svg>
);

const NO_FOLDERS: readonly ComposerFolder[] = [];
/** Kilo's board name for the root chat. */
const MAIN = "main";

/** Sends a `kilo.chat` telemetry event; never fails the caller. */
function useTrack() {
	const telemetry = useDomainObject(KernelTelemetry);
	return (event: string, data: Record<string, unknown> = {}) =>
		void telemetry?.methods.track({ event, data }).catch(() => undefined);
}

/**
 * The Swarm Board pane: a root chat's Kilo Swarm as a live conversation.
 * Header shows the worker avatar strip (dot = status, tooltip = name & state,
 * click opens the agent in a new pane), one board status badge, and actions.
 * The feed renders the agents' posts as conversation bubbles (main agent
 * right-aligned, workers left-aligned with monster avatars, coloured `@mentions`,
 * inline reply quotes, and time dividers at start and 10+ minute gaps), with
 * pending questions/permissions docked at the bottom.
 */
export function createSwarmBoardPane(services: ChatMirrorServices): FC<PaneProps> {
	return (props) => <SwarmBoardPane {...props} services={services} />;
}

function SwarmBoardPane({
	pane,
	workSessionId,
	visible,
	services,
}: PaneProps & { services: ChatMirrorServices }) {
	const rootChatId = swarmPaneRootChatId(pane);
	if (!rootChatId) {
		return (
			<Empty className="h-full">
				<EmptyHeader>
					<EmptyTitle>No chat to show</EmptyTitle>
					<EmptyDescription>
						Open the board from a chat that delegated work to subagents.
					</EmptyDescription>
				</EmptyHeader>
			</Empty>
		);
	}
	return (
		<ChatMirror services={services} workSessionId={workSessionId} chatId={rootChatId}>
			<PendingInteractionsProvider>
				<ChatPaneOpeners workSessionId={workSessionId} chatId={rootChatId}>
					<SwarmBoard
						rootChatId={rootChatId}
						workSessionId={workSessionId}
						visible={visible}
						services={services}
						conversation={swarmPaneConversation(pane)}
					/>
				</ChatPaneOpeners>
			</PendingInteractionsProvider>
		</ChatMirror>
	);
}

/** Scrolls an element of the board into view and flashes it. */
function reveal(container: HTMLElement | null, selector: string): boolean {
	const element = container?.querySelector<HTMLElement>(selector);
	if (!element) return false;
	const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
	element.scrollIntoView({ block: "center", behavior: reducedMotion ? "auto" : "smooth" });
	element.focus({ preventScroll: true });
	if (!reducedMotion)
		element.animate?.(
			[{ backgroundColor: "color-mix(in srgb, var(--color-primary) 18%, transparent)" }, {}],
			{ duration: 1_200, easing: "ease-out" },
		);
	return true;
}

const postSelector = (messageId: string) => `[data-message-id="${CSS.escape(messageId)}"]`;
const questionSelector = (chatId: string) => `[data-needs-you-chat="${CSS.escape(chatId)}"]`;

/** Where a focus request asked before the board opened points in the board. */
function revealFor(focus: BoardFocus | undefined): string | null {
	if (focus?.kind === "post") return postSelector(focus.messageId);
	return focus?.kind === "question" ? questionSelector(focus.chatId) : null;
}

/** The header's one status: Needs action, failed, In progress, or Done. */
function StatusPill({
	board,
	finishedAt,
}: {
	readonly board: SwarmBoardView;
	readonly finishedAt: number | undefined;
}) {
	const needsYou = board.team.filter((member) => member.needsYou).length;
	const failed = board.team.filter((member) => member.state === "failed").length;
	const working = board.team.some((member) => isActive(member.state));
	if (needsYou > 0) {
		return (
			<Badge
				variant="secondary"
				className="shrink-0 gap-1.5 text-xs font-medium"
				data-qa-id="swarm-board-status"
				data-status="needs-you"
			>
				<span aria-hidden className="bg-foreground size-1.5 rounded-full" />
				Needs action
			</Badge>
		);
	}
	if (failed > 0) {
		return (
			<Badge
				variant="destructive"
				className="shrink-0 gap-1.5 text-xs font-medium"
				data-qa-id="swarm-board-status"
				data-status="failed"
			>
				<span aria-hidden className="size-1.5 rounded-full bg-current" />
				{failed} failed
			</Badge>
		);
	}
	if (working) {
		return (
			<Badge
				variant="ghost"
				className="text-success shrink-0 gap-1.5 px-1 text-[13px] font-normal"
				data-qa-id="swarm-board-status"
				data-status="live"
			>
				<span aria-hidden className="size-1.5 rounded-full bg-current" />
				In progress
			</Badge>
		);
	}
	return (
		<Badge
			variant="ghost"
			className="text-muted-foreground shrink-0 gap-1 px-1 text-xs font-normal"
			data-qa-id="swarm-board-status"
			data-status="done"
		>
			<CheckIcon data-icon="inline-start" />
			Done{finishedAt ? ` ${clockTime(finishedAt)}` : ""}
		</Badge>
	);
}

/** Workers currently asked to wait via an unresolved HOLD addressed to them. */
function waitingWorkerIds(messages: readonly BoardMessage[]): ReadonlySet<string> {
	const holding = new Set<string>();
	const holdMessages = new Map<string, string>();
	for (const message of messages) {
		if (message.type === "HOLD" && message.to !== "ALL") {
			holding.add(message.to);
			holdMessages.set(message.id, message.to);
		} else if (message.type === "INFO" && message.replyTo) {
			const target = holdMessages.get(message.replyTo);
			if (target && message.from !== target) holding.delete(target);
		}
	}
	return holding;
}

function avatarStatusOf(member: TeamMember, waitingIds: ReadonlySet<string>): AvatarStatus {
	if (member.needsYou) return "needs-you";
	if (member.state === "failed") return "failed";
	if (isActive(member.state)) return waitingIds.has(member.chatId) ? "waiting" : "working";
	return "done";
}

/** File links, `#n` chips, and coloured `@mentions` in posts. */
function usePostExtensions(
	rootChatId: string,
	workSessionId: string,
	numbers: ReadonlyMap<string, number>,
	mentionTargets: readonly MentionTarget[],
) {
	const workspaceFolders =
		useDomainObjectState(
			Chats,
			(state: DomainObjectState<typeof Chats>) => state.chats[rootChatId]?.workspaceFolders,
		) ?? NO_FOLDERS;
	const files = useChatMarkdownExtensions({ workSessionId, workspaceFolders });
	const refs = postRefsExtension(new Set(numbers.values()));
	const mentions = mentionsExtension(mentionTargets);
	return [...files, ...(refs ? [refs] : []), ...(mentions ? [mentions] : [])];
}

/** Watches a working agent: renders a typing bubble when it's writing to the board. */
function WorkerWatch({
	member,
	services,
	name,
	color,
}: {
	readonly member: TeamMember;
	readonly services: ChatMirrorServices;
	readonly name: string;
	readonly color: string;
}) {
	const chat = useDomainObjectState(
		Chats,
		(state: DomainObjectState<typeof Chats>) => state.chats[member.chatId],
	);
	const activity = useAgentActivity(services, member.chatId, {
		...(chat?.directory ? { directory: chat.directory } : {}),
		...(chat ? { updatedAt: chat.updatedAt } : {}),
	});
	return activity?.writingToBoard ? <WritingIndicator name={name} color={color} /> : null;
}

/** A failed worker's card, with the files its edits touched. */
function FailedWorker({
	member,
	services,
	onOpen,
	canOpen,
}: {
	readonly member: TeamMember;
	readonly services: ChatMirrorServices;
	readonly onOpen: () => void;
	readonly canOpen: boolean;
}) {
	const chat = useDomainObjectState(
		Chats,
		(state: DomainObjectState<typeof Chats>) => state.chats[member.chatId],
	);
	const activity = useAgentActivity(services, member.chatId, {
		...(chat?.directory ? { directory: chat.directory } : {}),
		...(chat ? { updatedAt: chat.updatedAt } : {}),
	});
	return (
		<FailedAgentCard
			member={member}
			editedFiles={activity?.editedFiles ?? []}
			onOpen={onOpen}
			canOpen={canOpen}
		/>
	);
}

function SwarmBoard({
	rootChatId,
	workSessionId,
	visible,
	services,
	conversation,
}: {
	readonly rootChatId: string;
	readonly workSessionId: string;
	readonly visible: boolean;
	readonly services: ChatMirrorServices;
	readonly conversation: readonly [string, string] | null;
}) {
	const board = useSwarmBoard(rootChatId);
	const openSubagent = useOpenSubagentPane();
	const track = useTrack();
	const copyText = useShellCopyText();
	const notifications = useDomainObject(NotificationPreferences);
	const notifyNeedsYou =
		useDomainObjectState(
			NotificationPreferences,
			(state: DomainObjectState<typeof NotificationPreferences>) => state.needsYou !== "off",
		) ?? false;
	const now = useNow();
	const panes = useDomainObject(Panes);
	const openPanes = useDomainObjectState(
		Panes,
		(state: DomainObjectState<typeof Panes>) => state.byWorkSession[workSessionId]?.panes,
	);
	const interactions = usePendingInteractions();
	const storedFilter = useBoardFilter(rootChatId);
	const setStoredFilter = useSwarmBoardStore((state) => state.setFilter);
	const markSeen = useSwarmBoardStore((state) => state.markSeen);
	const clearFocus = useSwarmBoardStore((state) => state.clearFocus);
	const chats = useDomainObjectState(
		Chats,
		(state: DomainObjectState<typeof Chats>) => state.chats,
	);
	/** How far the person had read when the board opened: the divider stays put meanwhile. */
	const [seenAtOpen] = useState(() => useSwarmBoardStore.getState().seen[rootChatId]);
	const [confirmReset, setConfirmReset] = useState<number | null>(null);
	const [confirmStopAll, setConfirmStopAll] = useState(false);
	const [copiedBoard, setCopiedBoard] = useState(false);
	const [pendingReveal, setPendingReveal] = useState<string | null>(() =>
		revealFor(useSwarmBoardStore.getState().focus[rootChatId]),
	);
	const rootRef = useRef<HTMLDivElement>(null);
	const listRef = useRef<HTMLDivElement>(null);
	const following = useRef(true);
	const previousPosts = useRef<readonly BoardMessage[]>([]);
	const readingAnchor = useRef<{ element: HTMLElement; top: number } | null>(null);
	const [arrivals, setArrivals] = useState<readonly string[]>([]);
	const viewedPosts = useRef(new Set<string>());
	const filter: BoardFilter = conversation
		? { ...EMPTY_FILTER, agents: new Set(conversation), direction: "between" }
		: storedFilter;
	const setFilter = (next: BoardFilter) => setStoredFilter(rootChatId, next);

	const messages = board.feed.messages;
	const numbers = postNumbers(board.feed);
	const colorOf = (id: string) => board.colors.get(id) ?? MAIN_AGENT_COLOR;
	const nameOf = (id: string, label?: string) => participantName(id, label, board.team);
	const textClassOf = (id: string) => {
		if (id === "user") return "text-primary";
		if (id === MAIN || id === rootChatId) return "text-muted-foreground";
		return monsterOf(colorOf(id))?.textClassName ?? "text-foreground";
	};
	const memberOf = (id: string) =>
		board.team.find((member) => (id === MAIN ? member.main : member.chatId === id));
	const boardId = (member: TeamMember) => (member.main ? MAIN : member.chatId);

	const workers = board.team.filter((member) => !member.main);
	const orderedWorkers = orderWorkersByActivity(workers, messages);
	const waitingOnHold = waitingWorkerIds(messages);

	const mentionTargets: MentionTarget[] = [
		...workers.map((worker) => ({
			name: worker.title,
			className: textClassOf(worker.chatId),
		})),
		{ name: "Main agent", className: "text-muted-foreground" },
		{ name: "You", className: "text-primary" },
	];
	const extensions = usePostExtensions(rootChatId, workSessionId, numbers, mentionTargets);

	const filtering = isFiltering(filter);
	const shown = filterMessages(messages, filter, { mainChatId: rootChatId, nameOf, numbers });
	const working = board.team.filter((member) => isActive(member.state));
	const failed = workers.filter((member) => member.state === "failed");
	const settled = workers.length > 0 && working.length === 0;
	const finishedAt = settled
		? Math.max(0, ...workers.map((member) => member.completedAt ?? 0)) || undefined
		: undefined;
	const startedAt = Math.min(...workers.map((member) => member.startedAt ?? Infinity));
	const questions = interactions.questions.filter((question) => !isPlanFollowupRequest(question));
	const waiting = [
		...interactions.permissions.map((request) => ({
			kind: "permission" as const,
			chatId: request.sessionId,
			askedAt: request.askedAt,
			request,
		})),
		...questions.map((request) => ({
			kind: "question" as const,
			chatId: request.sessionID,
			askedAt: request.askedAt,
			request,
		})),
	].toSorted((a, b) => a.askedAt - b.askedAt);
	const chipCounts = {
		"needs-you": waiting.length,
		blocking: messages.filter(isBlocking).length,
		mentions: messages.filter((message) => message.to === "user").length,
	};
	const openSubagentIds = new Set(
		(openPanes ?? [])
			.filter((item) => item.kind === SUBAGENT_PANE_KIND)
			.map((item) => paneChatId(item))
			.filter((id): id is string => Boolean(id)),
	);

	const rememberPosition = () => {
		const list = listRef.current;
		if (!list || list.clientHeight === 0) return;
		const anchor = [...list.querySelectorAll<HTMLElement>("[data-message-id]")].find(
			(element) => element.getBoundingClientRect().bottom >= list.getBoundingClientRect().top,
		);
		readingAnchor.current = anchor
			? {
					element: anchor,
					top: anchor.getBoundingClientRect().top - list.getBoundingClientRect().top,
				}
			: null;
	};

	const openMain = () => {
		if (!panes) return;
		const existing = panes
			.getState()
			.byWorkSession[workSessionId]?.panes.find(
				(item) => item.kind === AGENT_PANE_KIND && paneChatId(item) === rootChatId,
			);
		void (
			existing
				? panes.methods.activate({ workSessionId, paneId: existing.id })
				: panes.methods.open({
						workSessionId,
						kind: AGENT_PANE_KIND,
						object: chatPaneObject(rootChatId),
					})
		).catch(() => toast.error("Could not open the chat"));
	};
	/** Opens an agent's transcript beside the board. */
	const openAgent = (id: string) => {
		if (id === MAIN || id === rootChatId) {
			openMain();
			return;
		}
		const member = memberOf(id);
		if (!member || !openSubagent) return;
		track(CHAT_TELEMETRY_EVENTS.swarmAgentOpened);
		openSubagent(member.chatId, member.title, member.parentChatId);
	};
	const canOpen = (id: string) =>
		id === MAIN || id === rootChatId ? !!panes : !!openSubagent && !!memberOf(id);
	const stop = (member: TeamMember) => {
		if (!member.jobId) return;
		track(CHAT_TELEMETRY_EVENTS.swarmJobCancelled);
		void board.cancelJob(member.jobId).catch((error: unknown) =>
			toast.error(`Could not stop ${member.title}`, {
				description: error instanceof Error ? error.message : undefined,
			}),
		);
	};
	const stopAll = () => {
		setConfirmStopAll(false);
		for (const member of workers) if (member.jobId) stop(member);
	};

	/** Shows a post: drops a filter hiding it, then scrolls to it. */
	const jumpTo = (messageId: string) => {
		if (filtering && !conversation && !shown.some((message) => message.id === messageId)) {
			setFilter(EMPTY_FILTER);
		}
		setPendingReveal(postSelector(messageId));
		setArrivals((current) => current.filter((id) => id !== messageId));
	};
	const jumpToNumber = (number: number) => {
		const id = [...numbers].find(([, n]) => n === number)?.[0];
		if (id) jumpTo(id);
	};

	/** Shows what another surface asked for (the composer's Answer, an agent pane's post). */
	const applyFocus = useEffectEvent((focus: BoardFocus) => {
		if (focus.kind === "post") {
			jumpTo(focus.messageId);
			return;
		}
		if (focus.kind === "agent") {
			setFilter({ ...EMPTY_FILTER, agents: new Set([focus.chatId]) });
			return;
		}
		if (filter.chip !== "all" || filter.query) setFilter(EMPTY_FILTER);
		setPendingReveal(questionSelector(focus.chatId));
	});
	useEffect(() => {
		clearFocus(rootChatId);
		return useSwarmBoardStore.subscribe((state) => {
			const focus = state.focus[rootChatId];
			if (!focus) return;
			clearFocus(rootChatId);
			applyFocus(focus);
		});
	}, [clearFocus, rootChatId]);

	useEffect(() => {
		if (!pendingReveal) return;
		if (reveal(rootRef.current, pendingReveal)) setPendingReveal(null);
	});

	// Read marks: posts at least half seen, in order, move the "seen" mark on.
	useEffect(() => {
		const list = listRef.current;
		if (!list || !visible || filtering || confirmReset !== null) return;
		const observer = new IntersectionObserver(
			(entries) => {
				for (const entry of entries) {
					if (entry.isIntersecting && entry.intersectionRatio >= 0.5) {
						const id = (entry.target as HTMLElement).dataset.readMessageId;
						if (id) viewedPosts.current.add(id);
					}
				}
				let through = useSwarmBoardStore.getState().seen[rootChatId] ?? 0;
				for (const message of messages) {
					if (message.timestamp <= through || message.from === "user") continue;
					if (!viewedPosts.current.has(message.id)) break;
					through = message.timestamp;
				}
				if (through > 0) markSeen(rootChatId, through);
				setArrivals((current) => {
					const remaining = current.filter((id) => !viewedPosts.current.has(id));
					return remaining.length === current.length ? current : remaining;
				});
			},
			{ root: list, threshold: 0.5 },
		);
		const observeAll = () => {
			for (const element of list.querySelectorAll<HTMLElement>("[data-read-message-id]"))
				observer.observe(element);
		};
		observeAll();
		const mutations = new MutationObserver(observeAll);
		mutations.observe(list, { childList: true, subtree: true });
		return () => {
			mutations.disconnect();
			observer.disconnect();
		};
	}, [visible, filtering, confirmReset, messages, markSeen, rootChatId]);

	// New posts: follow the bottom when there, else keep the reading position and offer a jump.
	useLayoutEffect(() => {
		const list = listRef.current;
		if (!list || board.loading) return;
		const previous = previousPosts.current;
		previousPosts.current = messages;
		setArrivals((current) => {
			const remaining = current.filter((id) => messages.some((message) => message.id === id));
			return remaining.length === current.length ? current : remaining;
		});
		if (previous.length === 0) {
			if (visible && !filtering) list.scrollTop = list.scrollHeight;
			rememberPosition();
			return;
		}
		const ids = new Set(previous.map((message) => message.id));
		const incoming = messages.filter(
			(message) => !ids.has(message.id) && message.timestamp >= (previous.at(-1)?.timestamp ?? 0),
		);
		if (incoming.length > 0 && visible && following.current && !filtering) {
			list.scrollTop = list.scrollHeight;
		} else {
			const anchor = readingAnchor.current;
			if (anchor?.element.isConnected && previous !== messages)
				list.scrollTop +=
					anchor.element.getBoundingClientRect().top -
					list.getBoundingClientRect().top -
					anchor.top;
			if (incoming.length > 0)
				setArrivals((current) => [
					...new Set([...current, ...incoming.map((message) => message.id)]),
				]);
		}
		rememberPosition();
	}, [messages, board.loading, filtering, rememberPosition, visible]);

	const loadOlder = () => {
		rememberPosition();
		following.current = false;
		void board.loadOlder();
	};

	const reset = async () => {
		if (confirmReset === null) return;
		const revision = confirmReset;
		setConfirmReset(null);
		const outcome = await board.reset(revision);
		track(CHAT_TELEMETRY_EVENTS.swarmBoardReset, { outcome });
		if (outcome === "changed") {
			toast.info("The board changed", {
				description: "New posts arrived. Review them before clearing the board.",
			});
		}
	};

	const copyBoard = () => {
		void copyText(boardMarkdown(shown, nameOf, numbers)).then(
			() => {
				setCopiedBoard(true);
				setTimeout(() => setCopiedBoard(false), 2_000);
			},
			() => toast.error("Could not copy the board"),
		);
	};

	if (board.loading) {
		return (
			<div className="flex h-full items-center justify-center" data-qa-id="swarm-board-loading">
				<Spinner />
			</div>
		);
	}

	const isNew = (message: BoardMessage) =>
		seenAtOpen !== undefined && message.timestamp > seenAtOpen && message.from !== "user";
	const newAtOpen = shown.filter(isNew).length;
	const byId = new Map(messages.map((message) => [message.id, message]));

	const waitingItems =
		(filter.chip === "all" || filter.chip === "needs-you") && !conversation
			? waiting.map((item) => {
					const member = memberOf(item.chatId === rootChatId ? MAIN : item.chatId);
					const name = member && !member.main ? member.title : "Main agent";
					return (
						<div
							key={`${item.kind}:${item.request.id}`}
							data-needs-you-chat={item.chatId}
							tabIndex={-1}
						>
							<NeedsYouItem
								member={member ?? { title: name, main: true }}
								color={colorOf(member ? boardId(member) : MAIN)}
							>
								{item.kind === "question" ? (
									<OpenCodeQuestionQuestionnaire
										request={item.request}
										submitLabel={`Send to ${name}`}
									/>
								) : (
									<OpenCodePermissionCard request={item.request} acceptOnEnter={false} />
								)}
							</NeedsYouItem>
						</div>
					);
				})
			: [];

	const feed = (): ReactNode[] => {
		let dividerShown = false;
		let previousTimestamp: number | undefined;
		const items: ReactNode[] = shown.flatMap((message) => {
			const nodes: ReactNode[] = [];
			if (shouldShowTimeDivider(previousTimestamp, message.timestamp)) {
				const includeDay =
					previousTimestamp === undefined || !sameLocalDay(previousTimestamp, message.timestamp);
				nodes.push(
					<TimeDivider
						key={`time:${message.id}`}
						label={timeDividerLabel(message.timestamp, now, includeDay)}
					/>,
				);
			}
			previousTimestamp = message.timestamp;
			const unreadDivider = !dividerShown && !filtering && isNew(message);
			if (unreadDivider) {
				dividerShown = true;
				nodes.push(<NewPostsDivider key="new-divider" count={newAtOpen} />);
			}
			const isMain = message.from === MAIN || message.from === rootChatId;
			const sender = memberOf(message.from);
			const senderDone =
				!isMain &&
				!!sender &&
				!isActive(sender.state) &&
				!sender.needsYou &&
				sender.state !== "failed";
			const replyTarget = message.replyTo ? byId.get(message.replyTo) : undefined;
			const directRecipient =
				message.to !== BOARD_EVERYONE && message.to !== MAIN && message.to !== rootChatId;
			nodes.push(
				<BoardPost
					key={message.id}
					message={message}
					isMain={isMain}
					fromName={nameOf(message.from, message.fromLabel)}
					toName={nameOf(message.to, message.toLabel)}
					directRecipient={directRecipient}
					toTextClassName={textClassOf(message.to)}
					color={colorOf(message.from)}
					senderDone={senderDone}
					replyTarget={replyTarget}
					replyTargetSender={
						replyTarget ? nameOf(replyTarget.from, replyTarget.fromLabel) : undefined
					}
					replyTargetNumber={message.replyTo ? numbers.get(message.replyTo) : undefined}
					query={filter.query}
					unread={isNew(message)}
					onJump={jumpTo}
					onJumpNumber={jumpToNumber}
					onOpenAgent={canOpen(message.from) ? openAgent : undefined}
					markdownExtensions={extensions}
				/>,
			);
			return nodes;
		});
		if (!filtering) {
			for (const member of failed)
				items.push(
					<FailedWorker
						key={`failed:${member.chatId}`}
						member={member}
						services={services}
						onOpen={() => openAgent(member.chatId)}
						canOpen={canOpen(member.chatId)}
					/>,
				);
			for (const member of working)
				if (!member.main)
					items.push(
						<WorkerWatch
							key={`watch:${member.chatId}`}
							member={member}
							services={services}
							name={member.title}
							color={colorOf(member.chatId)}
						/>,
					);
			if (settled && waiting.length === 0) {
				const took =
					finishedAt && Number.isFinite(startedAt) ? duration(finishedAt - startedAt) : undefined;
				items.push(<SwarmDoneMarker key="done" agents={workers.length} elapsed={took} />);
			}
		}
		return items;
	};

	const unavailable = board.error !== null && board.feed.revision === null;
	const title = conversation
		? `${nameOf(conversation[0])} ↔ ${nameOf(conversation[1])}`
		: chats?.[rootChatId]?.title || "Delegated work";
	const filteredAgent = !conversation && filter.agents.size === 1 ? [...filter.agents][0]! : null;
	const searchable = !conversation && messages.length >= SEARCH_FROM_POSTS;

	const emptyBoard = () => {
		if (working.length > 0) {
			return (
				<Empty className="h-full min-h-56" data-qa-id="swarm-board-empty">
					<EmptyHeader>
						<EmptyMedia>
							<SwarmFaces team={workers} colors={board.colors} />
						</EmptyMedia>
						<EmptyTitle>
							{working.length === 1
								? "1 agent is working quietly"
								: `${working.length} agents are working quietly`}
						</EmptyTitle>
						<EmptyDescription>
							Posts appear here when they coordinate or need you. Click an avatar above to open an
							agent.
						</EmptyDescription>
					</EmptyHeader>
				</Empty>
			);
		}
		if (settled) {
			return (
				<Empty className="h-full min-h-56" data-qa-id="swarm-board-empty">
					<EmptyHeader>
						<EmptyMedia variant="icon">
							<MessageSquareIcon />
						</EmptyMedia>
						<EmptyTitle>No posts on this board</EmptyTitle>
						<EmptyDescription>
							{workers.length === 1 ? "The subagent" : `${workers.length} subagents`} finished
							without posting. Their reports went to the main agent, in the chat.
						</EmptyDescription>
					</EmptyHeader>
					<EmptyContent>
						<Button
							size="sm"
							variant="outline"
							disabled={!panes}
							onClick={openMain}
							data-qa-id="swarm-board-empty-open-chat"
						>
							Go to main chat
						</Button>
					</EmptyContent>
				</Empty>
			);
		}
		return (
			<Empty className="h-full min-h-56" data-qa-id="swarm-board-empty">
				<EmptyHeader>
					<EmptyMedia variant="icon">
						<MessageSquareIcon />
					</EmptyMedia>
					<EmptyTitle>Nothing on the board yet</EmptyTitle>
					<EmptyDescription>Agents post findings and questions here as they work.</EmptyDescription>
				</EmptyHeader>
			</Empty>
		);
	};

	const boardList = (
		<div className="flex min-h-0 flex-1 flex-col">
			{searchable ? (
				<BoardSearch filter={filter} onChange={setFilter} counts={chipCounts} active={visible} />
			) : null}
			{filteredAgent ? (
				<div
					className="flex shrink-0 items-center gap-2 px-3.5 pt-2 text-xs"
					data-qa-id="swarm-board-agent-filter"
				>
					<span className="text-muted-foreground">Showing posts with</span>
					<Badge variant="secondary" className="gap-1 pe-1">
						{nameOf(filteredAgent)}
						<Button
							variant="ghost"
							size="icon-xs"
							className="size-4 rounded-full"
							aria-label="Show every post"
							onClick={() => setFilter(EMPTY_FILTER)}
							data-qa-id="swarm-board-agent-filter-clear"
						>
							<XIcon />
						</Button>
					</Badge>
				</div>
			) : null}
			<div
				ref={listRef}
				className="scroll-fade-y min-h-0 flex-1 overflow-y-auto px-3.5 pt-2 pb-3 [overflow-anchor:none]"
				data-qa-id="swarm-board-messages"
				onScroll={(event) => {
					const list = event.currentTarget;
					following.current = list.scrollHeight - list.scrollTop - list.clientHeight < 32;
					rememberPosition();
				}}
				onClick={(event) => {
					const ref = (event.target as HTMLElement).closest<HTMLElement>("[data-post-ref]");
					if (ref) jumpToNumber(Number(ref.dataset.postRef));
				}}
				onKeyDown={(event) => {
					const ref = (event.target as HTMLElement).closest<HTMLElement>("[data-post-ref]");
					if (ref && (event.key === "Enter" || event.key === " ")) {
						event.preventDefault();
						jumpToNumber(Number(ref.dataset.postRef));
					}
				}}
			>
				{board.feed.hasMore ? (
					<div className="mb-3 flex justify-center">
						<Button
							size="sm"
							variant="ghost"
							disabled={board.loadingOlder}
							onClick={loadOlder}
							data-qa-id="swarm-board-older"
						>
							{board.loadingOlder ? <Spinner /> : null}
							Show older posts
						</Button>
					</div>
				) : null}
				{unavailable ? null : messages.length === 0 &&
				  waiting.length === 0 &&
				  failed.length === 0 ? (
					emptyBoard()
				) : filtering && shown.length === 0 && filter.chip !== "needs-you" ? (
					<Empty className="py-8" data-qa-id="swarm-board-no-match">
						<EmptyHeader>
							<EmptyDescription>
								No matches in loaded posts.
								{board.feed.hasMore ? " Show older posts to search more." : ""}
							</EmptyDescription>
						</EmptyHeader>
					</Empty>
				) : (
					<ol className="flex flex-col gap-4">{feed()}</ol>
				)}
			</div>
			{arrivals.length > 0 ? (
				<div className="flex shrink-0 justify-center pb-2.5">
					<Button
						size="sm"
						variant="default"
						className="rounded-full"
						data-qa-id="swarm-board-new-messages"
						onClick={() => jumpTo(arrivals[0]!)}
					>
						<ArrowDownIcon data-icon="inline-start" />
						{arrivals.length} more new {arrivals.length === 1 ? "post" : "posts"}
					</Button>
				</div>
			) : null}
			{waitingItems.length > 0 ? (
				<div
					className="scroll-fade-y flex max-h-[45%] shrink-0 flex-col gap-2 overflow-y-auto border-t px-3.5 py-2.5"
					data-qa-id="swarm-board-needs-you-dock"
				>
					{waitingItems}
				</div>
			) : null}
		</div>
	);

	return (
		<TooltipProvider>
			<div
				ref={rootRef}
				className="bg-pane flex h-full min-h-0 flex-col overflow-hidden"
				data-qa-id="swarm-board"
			>
				<header className="flex shrink-0 items-center gap-1.5 border-b px-3 py-2">
					{conversation ? (
						<span className="truncate text-xs font-medium" data-qa-id="swarm-board-title">
							{title}
						</span>
					) : (
						<div
							className="no-scrollbar scroll-fade-x -m-1.5 flex min-w-0 [scroll-padding-inline:1.25rem] items-center gap-1 overflow-x-auto overflow-y-hidden p-1.5 [--scroll-fade-reveal:1.25rem]"
							data-qa-id="swarm-avatar-strip"
						>
							{orderedWorkers.map((member) => {
								const status = avatarStatusOf(member, waitingOnHold);
								const stateLabel = memberStateLabel(member);
								const selected =
									filteredAgent === member.chatId || openSubagentIds.has(member.chatId);
								const done = status === "done";
								return (
									<Tooltip key={member.chatId}>
										<TooltipTrigger
											render={
												<Button
													variant="ghost"
													size="icon-xs"
													className="size-6.5 shrink-0 rounded-full p-0 hover:bg-transparent"
													aria-label={`${member.title}, ${stateLabel}`}
													disabled={!canOpen(member.chatId)}
													onClick={() => openAgent(member.chatId)}
													data-qa-id="swarm-avatar-button"
													data-chat-id={member.chatId}
												/>
											}
										>
											<AgentAvatar
												name={member.title}
												color={colorOf(member.chatId)}
												done={done}
												status={status}
												selected={selected}
											/>
										</TooltipTrigger>
										<TooltipContent>
											{member.title} · {stateLabel}
										</TooltipContent>
									</Tooltip>
								);
							})}
						</div>
					)}
					<span className="flex-1" />
					<StatusPill board={board} finishedAt={finishedAt} />
					<DropdownMenu>
						<DropdownMenuTrigger
							render={
								<Button
									variant="ghost"
									size="icon-sm"
									className="ms-1"
									aria-label="Board actions"
									data-qa-id="swarm-board-actions"
								/>
							}
						>
							<EllipsisIcon />
						</DropdownMenuTrigger>
						<DropdownMenuContent align="end" className="min-w-64">
							<DropdownMenuGroup>
								<DropdownMenuItem
									disabled={!panes}
									onClick={openMain}
									data-qa-id="swarm-board-open-chat"
								>
									<MessageSquareIcon />
									Go to main chat
								</DropdownMenuItem>
								<DropdownMenuItem
									data-qa-id="swarm-board-copy"
									disabled={shown.length === 0}
									onClick={copyBoard}
								>
									{copiedBoard ? <CheckIcon /> : <CopyIcon />}
									{filtering ? "Copy shown posts as Markdown" : "Copy board as Markdown"}
								</DropdownMenuItem>
								{notifications ? (
									<DropdownMenuCheckboxItem
										checked={notifyNeedsYou}
										onCheckedChange={(checked) =>
											void notifications.methods
												.setMode({ cue: "needsYou", mode: checked ? "smart" : "off" })
												.catch(() => toast.error("Could not change notifications"))
										}
										data-qa-id="swarm-board-notify"
									>
										<BellIcon />
										Notify when an agent needs me
									</DropdownMenuCheckboxItem>
								) : null}
							</DropdownMenuGroup>
							{conversation ? null : (
								<>
									<DropdownMenuSeparator />
									<DropdownMenuGroup>
										<DropdownMenuItem
											disabled={!workers.some((member) => member.jobId)}
											onClick={() => setConfirmStopAll(true)}
											data-qa-id="swarm-board-stop-all"
										>
											<SquareIcon className="fill-current" />
											Stop all agents
										</DropdownMenuItem>
									</DropdownMenuGroup>
									<DropdownMenuSeparator />
									<DropdownMenuGroup>
										<DropdownMenuItem
											variant="destructive"
											data-qa-id="swarm-board-reset"
											disabled={messages.length === 0 || board.feed.revision === null}
											onClick={() => setConfirmReset(board.feed.revision)}
										>
											<Trash2Icon />
											Clear board…
										</DropdownMenuItem>
									</DropdownMenuGroup>
								</>
							)}
						</DropdownMenuContent>
					</DropdownMenu>
				</header>
				{unavailable ? (
					<Empty className="shrink-0 py-4" data-qa-id="swarm-board-unavailable">
						<EmptyHeader>
							<EmptyMedia variant="icon">
								<MessagesSquareIcon />
							</EmptyMedia>
							<EmptyTitle>The board isn't available for this chat</EmptyTitle>
							<EmptyDescription>
								The board could not be loaded; this chat may not support Kilo Swarm.
							</EmptyDescription>
							<p className="text-muted-foreground/70 mt-1 text-xs">{board.error}</p>
						</EmptyHeader>
						<EmptyContent>
							<Button size="sm" variant="outline" onClick={board.refresh}>
								Try again
							</Button>
						</EmptyContent>
					</Empty>
				) : board.error ? (
					<Alert
						variant="destructive"
						className="mx-4 mt-3 w-auto shrink-0"
						data-qa-id="swarm-board-error"
					>
						<CircleAlertIcon />
						<AlertTitle>Board update incomplete</AlertTitle>
						<AlertDescription>{board.error}</AlertDescription>
					</Alert>
				) : null}
				{boardList}
				<AlertDialog
					open={confirmReset !== null}
					onOpenChange={(value) => {
						if (!value) setConfirmReset(null);
					}}
				>
					<AlertDialogContent data-qa-id="swarm-board-reset-dialog">
						<AlertDialogHeader>
							<AlertDialogTitle>Clear the board?</AlertDialogTitle>
							<AlertDialogDescription>
								Removes the board's posts for every agent. Conversations and running work are not
								affected. New arrivals require another review before clearing.
							</AlertDialogDescription>
						</AlertDialogHeader>
						<AlertDialogFooter>
							<AlertDialogCancel>Cancel</AlertDialogCancel>
							<AlertDialogAction
								variant="destructive"
								data-qa-id="swarm-board-reset-confirm"
								onClick={() => void reset()}
							>
								Clear board
							</AlertDialogAction>
						</AlertDialogFooter>
					</AlertDialogContent>
				</AlertDialog>
				<AlertDialog open={confirmStopAll} onOpenChange={setConfirmStopAll}>
					<AlertDialogContent data-qa-id="swarm-board-stop-all-dialog">
						<AlertDialogHeader>
							<AlertDialogTitle>Stop all agents?</AlertDialogTitle>
							<AlertDialogDescription>
								Every running subagent stops now. Work they already saved stays; the main agent is
								told they were stopped.
							</AlertDialogDescription>
						</AlertDialogHeader>
						<AlertDialogFooter>
							<AlertDialogCancel>Cancel</AlertDialogCancel>
							<AlertDialogAction
								variant="destructive"
								data-qa-id="swarm-board-stop-all-confirm"
								onClick={stopAll}
							>
								Stop all
							</AlertDialogAction>
						</AlertDialogFooter>
					</AlertDialogContent>
				</AlertDialog>
			</div>
		</TooltipProvider>
	);
}
