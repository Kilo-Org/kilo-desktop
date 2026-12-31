import { useAuiState } from "@assistant-ui/react";
import { CheckIcon, PlayIcon, XIcon } from "lucide-react";
import { useEffect, useSyncExternalStore, type FC } from "react";

import { useDomainObjectState } from "@kilo-desktop/kernel/web";
import { Chats, type ServerConnection } from "@kilo-desktop/plugin-core/contracts";
import { Button } from "@kilo-desktop/ui/components/button";
import { toast } from "@kilo-desktop/ui/components/sonner";
import { Spinner } from "@kilo-desktop/ui/components/spinner";

import { usePendingInteractions } from "../interactions/PendingInteractionsContext";
import { useChatConnection } from "../runtime/chat-connection";
import { selectOpenCodeExtras } from "../runtime/use-optional-opencode-runtime-extras";
import { prepareForPrompt, useModelSourcesRef } from "../selection/model-source";
import { useSubagentActivity } from "../subagents/SubagentActivityContext";
import { turnErrorText } from "../thread/chat-error";
import { ComposerShelf } from "../thread/composer-shelf";
import { resolveResumeTarget, resumeInterruptedSession, type ResumeTarget } from "./session-resume";

type ResumeNotice = "dismissed" | "sending" | "sent";

/**
 * Per-turn resume notice state, by `${sessionID}:${messageID}`. A store rather
 * than component state: a window can show the chat's composer twice, and both
 * must agree that the same resume was dismissed, is in flight, or was sent.
 */
const notices = new Map<string, ResumeNotice>();
const noticeListeners = new Set<() => void>();

function setNotice(key: string, notice: ResumeNotice | undefined): void {
	if (notice) notices.set(key, notice);
	else notices.delete(key);
	for (const listener of noticeListeners) listener();
}

function subscribeToNotices(listener: () => void): () => void {
	noticeListeners.add(listener);
	return () => {
		noticeListeners.delete(listener);
	};
}

const useNotice = (key: string | undefined): ResumeNotice | undefined =>
	useSyncExternalStore(subscribeToNotices, () => (key ? notices.get(key) : undefined));

/** Test-only reset — call in afterEach to start each test with clean notice state. */
export function resetDismissedResumeTargets(): void {
	notices.clear();
	for (const listener of noticeListeners) listener();
}

type ResumeShelfRowProps = {
	readonly target: ResumeTarget;
	readonly targetKey: string;
	readonly connection: ServerConnection;
	readonly onDismiss: () => void;
};

/**
 * Keyed per `${sessionID}:${messageID}` so the notice stays latched across the
 * gap between HTTP 200 and SSE `session.status: busy`. Only a failed request
 * releases `sending`, since a second in-place re-prompt sent before `busy`
 * arrives would queue a second run of the same turn; an accepted one reads
 * `sent` until the shelf goes away.
 *
 * Kilo can accept an in-place re-prompt without starting a run (a session a
 * Stop paused). Then no `busy` comes, the row keeps `sent` without a spinner,
 * and Dismiss is the way out.
 */
const ResumeShelfRow: FC<ResumeShelfRowProps> = ({ target, targetKey, connection, onDismiss }) => {
	const modelSources = useModelSourcesRef();
	const notice = useNotice(targetKey);
	const sending = notice === "sending";
	const sent = notice === "sent";

	// The shelf goes away when the run starts, the target changes, or the person
	// dismisses: none of them should block a later resume of another interruption.
	useEffect(
		() => () => {
			const held = notices.get(targetKey);
			if (held === "sending" || held === "sent") setNotice(targetKey, undefined);
		},
		[targetKey],
	);

	const label = target.reason === "stopped" ? "Response stopped" : "Response interrupted";
	const announcement = sending ? "Resuming…" : sent ? "Resume sent" : "";

	const handleResume = async () => {
		if (notice) return;
		setNotice(targetKey, "sending");
		try {
			if (target.model) {
				await prepareForPrompt(target.model, modelSources.current);
			}
			await resumeInterruptedSession({ connection, target });
		} catch (caught) {
			setNotice(targetKey, undefined);
			const description = turnErrorText(caught);
			toast.error("Could not resume the session", description ? { description } : undefined);
			return;
		}
		setNotice(targetKey, "sent");
	};

	return (
		<ComposerShelf data-qa-id="kilo-resume-shelf">
			<span role="status" className="sr-only" data-qa-id="kilo-resume-status">
				{announcement}
			</span>
			<div className="flex h-8 w-full items-center justify-between gap-2 pr-1 pl-3">
				<span
					data-qa-id="kilo-resume-label"
					className="text-muted-foreground min-w-0 truncate text-xs font-medium"
				>
					{label}
				</span>
				<div className="flex shrink-0 items-center gap-1">
					<Button
						type="button"
						variant="ghost"
						size="xs"
						disabled={sending || sent}
						onClick={() => void handleResume()}
						data-qa-id="kilo-resume-button"
						className="text-foreground hover:bg-muted/50 gap-1.5"
					>
						{sending ? (
							<Spinner data-icon="inline-start" aria-hidden="true" />
						) : sent ? (
							<CheckIcon className="size-3" aria-hidden="true" />
						) : (
							<PlayIcon className="size-3 fill-current" aria-hidden="true" />
						)}
						{sending ? "Resuming…" : sent ? "Resume sent" : "Resume"}
					</Button>
					<Button
						type="button"
						variant="ghost"
						size="icon-xs"
						onClick={onDismiss}
						aria-label="Dismiss resume notice"
						data-qa-id="kilo-resume-dismiss"
						className="text-muted-foreground hover:text-foreground"
					>
						<XIcon className="size-3.5" aria-hidden="true" />
					</Button>
				</div>
			</div>
		</ComposerShelf>
	);
};

/**
 * Compact shelf docked above the composer when a chat's trailing turn was
 * interrupted (app closed mid-run, server restart, or Stop), letting the user
 * continue in place without typing a follow-up prompt.
 */
export const ComposerResumeShelf: FC = () => {
	// Nothing is resumable mid-run, so skip the thread state that changes on every streamed token.
	const state = useAuiState((s) =>
		s.thread.isRunning ? undefined : selectOpenCodeExtras(s.thread.extras)?.state,
	);
	const chatId = useAuiState((s) => s.threadListItem.remoteId);
	// Live only: kilo.core does not restore `lastError` on reopen, so a prompt that
	// failed before the app closed is offered once more and fails again visibly.
	const hasTurnError =
		useDomainObjectState(Chats, (chats) =>
			chatId ? chats.chats[chatId]?.activity.lastError !== undefined : false,
		) ?? false;
	const { connection } = useChatConnection();
	const { hasActiveSubagents } = useSubagentActivity();
	const pendingInteractions = usePendingInteractions();

	const hasPendingInteractions =
		pendingInteractions.permissions.length > 0 || pendingInteractions.questions.length > 0;

	const target = resolveResumeTarget(state, {
		hasActiveSubagents,
		hasPendingInteractions,
		hasTurnError,
	});

	const targetKey = target ? `${target.sessionID}:${target.messageID}` : undefined;
	const notice = useNotice(targetKey);

	if (!target || !targetKey || !connection || notice === "dismissed") return null;

	return (
		<ResumeShelfRow
			key={targetKey}
			target={target}
			targetKey={targetKey}
			connection={connection}
			onDismiss={() => setNotice(targetKey, "dismissed")}
		/>
	);
};
