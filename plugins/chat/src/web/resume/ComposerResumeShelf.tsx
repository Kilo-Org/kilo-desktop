import { useAuiState } from "@assistant-ui/react";
import { PlayIcon, XIcon } from "lucide-react";
import { useState, useSyncExternalStore, type FC } from "react";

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

/**
 * Interrupted turns the person dismissed, by `${sessionID}:${messageID}`. A
 * store rather than state: a window can show the chat's composer twice, and
 * every one of them must stop offering the same resume.
 */
const dismissedTargets = new Set<string>();
const dismissalListeners = new Set<() => void>();

const notifyDismissals = () => {
	for (const listener of dismissalListeners) listener();
};

function dismissResumeTarget(key: string): void {
	dismissedTargets.add(key);
	notifyDismissals();
}

function subscribeToDismissals(listener: () => void): () => void {
	dismissalListeners.add(listener);
	return () => dismissalListeners.delete(listener);
}

/** Test-only reset — call in afterEach to start each test with clean dismissal state. */
export function resetDismissedResumeTargets(): void {
	dismissedTargets.clear();
	notifyDismissals();
}

type ResumeShelfRowProps = {
	readonly target: ResumeTarget;
	readonly connection: ServerConnection;
	readonly onDismiss: () => void;
};

/**
 * Keyed per `${sessionID}:${messageID}` so `isSubmitting` stays latched across
 * the gap between HTTP 200 and SSE `session.status: busy`, and resets
 * automatically when the shelf unmounts (run started) or targets a new message.
 *
 * An unanswered prompt releases the latch as soon as the request settles: Kilo
 * can store an in-place re-prompt without starting a run when a Stop paused the
 * session, and no `busy` would ever come to clear it. The resume endpoint
 * always starts the run it accepts, so an assistant turn keeps the latch.
 */
const ResumeShelfRow: FC<ResumeShelfRowProps> = ({ target, connection, onDismiss }) => {
	const modelSources = useModelSourcesRef();
	const [isSubmitting, setIsSubmitting] = useState(false);

	const label = target.reason === "stopped" ? "Response stopped" : "Response interrupted";

	const handleResume = () => {
		if (isSubmitting) return;
		setIsSubmitting(true);
		void (async () => {
			if (target.model) {
				await prepareForPrompt(target.model, modelSources.current);
			}
			await resumeInterruptedSession({ connection, target });
		})()
			.then(() => {
				if (target.kind === "user") setIsSubmitting(false);
			})
			.catch((caught: unknown) => {
				const description = turnErrorText(caught);
				toast.error("Could not resume the session", description ? { description } : undefined);
				setIsSubmitting(false);
			});
	};

	return (
		<ComposerShelf data-qa-id="kilo-resume-shelf">
			<div className="flex h-8 w-full items-center justify-between gap-2 pr-1 pl-3">
				<span
					role="status"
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
						disabled={isSubmitting}
						onClick={handleResume}
						data-qa-id="kilo-resume-button"
						className="text-foreground hover:bg-muted/50 gap-1.5"
					>
						{isSubmitting ? (
							<Spinner data-icon="inline-start" aria-hidden="true" />
						) : (
							<PlayIcon className="size-3 fill-current" aria-hidden="true" />
						)}
						{isSubmitting ? "Resuming…" : "Resume"}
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
	const state = useAuiState((s) => selectOpenCodeExtras(s.thread.extras)?.state);
	const isRunning = useAuiState((s) => s.thread.isRunning);
	const chatId = useAuiState((s) => s.threadListItem.remoteId);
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
		isRunning,
		hasActiveSubagents,
		hasPendingInteractions,
		hasTurnError,
	});

	const targetKey = target ? `${target.sessionID}:${target.messageID}` : undefined;
	const dismissed = useSyncExternalStore(subscribeToDismissals, () =>
		targetKey ? dismissedTargets.has(targetKey) : false,
	);

	if (!target || !targetKey || !connection || dismissed) return null;

	return (
		<ResumeShelfRow
			key={targetKey}
			target={target}
			connection={connection}
			onDismiss={() => dismissResumeTarget(targetKey)}
		/>
	);
};
