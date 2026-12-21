import { useAuiState } from "@assistant-ui/react";
import { PlayIcon, XIcon } from "lucide-react";
import { useState, type FC } from "react";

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
import { ComposerShelf } from "../thread/composer-shelf";
import { resolveResumeTarget, resumeInterruptedSession, type ResumeTarget } from "./session-resume";

/** Tracks dismissed `${sessionID}:${messageID}` interrupted turns for this app session. */
const dismissedTargets = new Set<string>();

/** Test-only reset — call in afterEach to start each test with clean dismissal state. */
export function resetDismissedResumeTargets(): void {
	dismissedTargets.clear();
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null;

const resumeErrorDescription = (caught: unknown): string | undefined => {
	if (caught instanceof Error && caught.message) return caught.message;
	if (!isRecord(caught)) return undefined;
	if (typeof caught.message === "string" && caught.message) return caught.message;
	if (isRecord(caught.data) && typeof caught.data.message === "string" && caught.data.message) {
		return caught.data.message;
	}
	return undefined;
};

type ResumeShelfRowProps = {
	readonly target: ResumeTarget;
	readonly connection: ServerConnection;
	readonly onDismiss: () => void;
};

/**
 * Keyed per `${sessionID}:${messageID}` so `isSubmitting` stays latched across
 * the gap between HTTP 200 and SSE `session.status: busy`, and resets
 * automatically when the shelf unmounts (run started) or targets a new message.
 * Dismiss stays enabled: Kilo can accept an in-place re-prompt without starting
 * a run (a session a Stop paused), which would otherwise hold the latch for good.
 */
const ResumeShelfRow: FC<ResumeShelfRowProps> = ({ target, connection, onDismiss }) => {
	const modelSources = useModelSourcesRef();
	const [isSubmitting, setIsSubmitting] = useState(false);

	const label = target.reason === "stopped" ? "Response stopped" : "Response interrupted";

	const handleResume = async () => {
		if (isSubmitting) return;
		setIsSubmitting(true);
		try {
			if (target.model) {
				await prepareForPrompt(target.model, modelSources.current);
			}
			await resumeInterruptedSession({ connection, target });
		} catch (caught) {
			setIsSubmitting(false);
			const description = resumeErrorDescription(caught);
			toast.error("Could not resume the session", description ? { description } : undefined);
		}
	};

	return (
		<ComposerShelf data-qa-id="kilo-resume-shelf">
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
						disabled={isSubmitting}
						onClick={() => void handleResume()}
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
	const [, setDismissVersion] = useState(0);

	const hasPendingInteractions =
		pendingInteractions.permissions.length > 0 || pendingInteractions.questions.length > 0;

	const target = resolveResumeTarget(state, {
		isRunning,
		hasActiveSubagents,
		hasPendingInteractions,
		hasTurnError,
	});

	const targetKey = target ? `${target.sessionID}:${target.messageID}` : undefined;

	if (!target || !targetKey || !connection || dismissedTargets.has(targetKey)) {
		return null;
	}

	return (
		<ResumeShelfRow
			key={targetKey}
			target={target}
			connection={connection}
			onDismiss={() => {
				dismissedTargets.add(targetKey);
				setDismissVersion((version) => version + 1);
			}}
		/>
	);
};
