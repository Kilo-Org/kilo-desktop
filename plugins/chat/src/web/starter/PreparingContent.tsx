import { PaperclipIcon, RotateCwIcon, Trash2Icon, TriangleAlertIcon } from "lucide-react";
import { useState } from "react";

import type { DomainObjectHandle } from "@kilo-desktop/kernel";
import type { WorkSessions, WorkSessionSetup } from "@kilo-desktop/plugin-work-sessions/contracts";
import { Button } from "@kilo-desktop/ui/components/button";
import { toast } from "@kilo-desktop/ui/components/sonner";

import { WorkingStatusContent } from "../thread/working-indicator";
import { clearPendingStart, type PendingStart } from "./pending-start";

/**
 * Shown inside `Thread`'s message group while its work session's isolated copy
 * is created (or after creation fails), and while the newly created chat loads
 * its first user message. Hands off seamlessly when real messages arrive.
 */
export function PreparingContent({
	workSessionId,
	setup,
	pendingStart,
	workSessions,
}: {
	readonly workSessionId: string;
	readonly setup: WorkSessionSetup | undefined;
	readonly pendingStart: PendingStart | undefined;
	readonly workSessions: DomainObjectHandle<typeof WorkSessions> | null;
}) {
	const [busy, setBusy] = useState(false);
	const message = pendingStart?.message;

	const retry = () => {
		if (!workSessions || busy) return;
		setBusy(true);
		const run = pendingStart
			? pendingStart.retry()
			: workSessions.methods.retrySetup({ id: workSessionId }).then(() => undefined);
		void run
			.catch((error: unknown) => {
				toast.error("Could not retry worktree setup", {
					description: error instanceof Error ? error.message : String(error),
				});
			})
			.finally(() => setBusy(false));
	};

	const remove = () => {
		if (!workSessions || busy) return;
		setBusy(true);
		clearPendingStart(workSessionId);
		void workSessions.methods
			.remove({ id: workSessionId })
			.catch((error: unknown) => {
				toast.error("Could not delete the session", {
					description: error instanceof Error ? error.message : String(error),
				});
			})
			.finally(() => setBusy(false));
	};

	const statusText =
		setup?.status === "preparing"
			? setup.baseBranch
				? `Creating worktree from ${setup.baseBranch}…`
				: "Creating worktree…"
			: "Starting chat…";

	return (
		<div data-qa-id="kilo-agent-preparing" className="space-y-4">
			{message ? (
				<div
					data-role="user"
					className="grid auto-rows-auto grid-cols-[minmax(72px,1fr)_auto] content-start gap-y-2 px-2 [&:where(>*)]:col-start-2"
				>
					{message.attachments.length > 0 ? (
						<div className="flex flex-wrap justify-end gap-1.5">
							{message.attachments.map((attachment) => (
								<span
									key={attachment.id}
									className="border-border-subtle bg-pane-raised text-muted-foreground inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-xs"
								>
									<PaperclipIcon className="size-3" />
									{attachment.name}
								</span>
							))}
						</div>
					) : null}
					{message.text ? (
						<div className="relative col-start-2 w-fit max-w-full min-w-0 justify-self-end pb-7">
							<div className="text-foreground bg-pane-raised rounded-xl px-4 py-2 text-sm wrap-break-word whitespace-pre-wrap">
								{message.text}
							</div>
						</div>
					) : null}
				</div>
			) : null}

			{setup?.status === "failed" ? (
				<div
					role="alert"
					data-qa-id="kilo-agent-setup-failed"
					className="border-destructive/30 bg-destructive/5 mx-2 flex flex-col gap-3 rounded-xl border p-4 text-sm transition-[opacity,transform] duration-[180ms] ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none starting:translate-y-1 starting:scale-[0.98] starting:opacity-0"
				>
					<div className="flex items-start gap-2.5">
						<TriangleAlertIcon className="text-destructive mt-0.5 size-4 shrink-0" />
						<div className="min-w-0 space-y-1">
							<div className="text-foreground font-medium">Could not create worktree</div>
							<div className="text-muted-foreground text-xs break-words">{setup.error}</div>
						</div>
					</div>
					<div className="flex items-center gap-2">
						<Button
							size="sm"
							onClick={retry}
							disabled={busy || !workSessions}
							className="active:scale-[0.97]"
						>
							<RotateCwIcon />
							Retry
						</Button>
						<Button
							size="sm"
							variant="outline"
							onClick={remove}
							disabled={busy || !workSessions}
							className="active:scale-[0.97]"
						>
							<Trash2Icon />
							Delete session
						</Button>
					</div>
				</div>
			) : (
				<div
					role="status"
					aria-live="polite"
					aria-label={statusText}
					data-qa-id="kilo-agent-setup-preparing"
					className="text-muted-foreground flex w-fit items-center gap-2 px-2 py-1 text-sm transition-[opacity,transform] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none starting:translate-y-1 starting:opacity-0"
				>
					<WorkingStatusContent label={statusText} />
				</div>
			)}
		</div>
	);
}
