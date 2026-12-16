import { RotateCwIcon, Trash2Icon, TriangleAlertIcon } from "lucide-react";
import { useState } from "react";

import { useDomainObject } from "@kilo-desktop/kernel/web";
import { Button } from "@kilo-desktop/ui/components/button";
import {
	Empty,
	EmptyContent,
	EmptyDescription,
	EmptyHeader,
	EmptyMedia,
	EmptyTitle,
} from "@kilo-desktop/ui/components/empty";
import { Spinner } from "@kilo-desktop/ui/components/spinner";

import { WorkSessions, type WorkSession, type WorkSessionSetup } from "../../contracts";
import { reportFailure } from "../shared/report-failure";

/**
 * Shown in a work session's pane canvas (or inside a pane that does not render
 * its own preparing UI) while a new isolated copy is created or after creation
 * fails.
 */
export function WorkSessionSetupView({
	workSession,
	setup,
}: {
	readonly workSession: WorkSession;
	readonly setup: WorkSessionSetup;
}) {
	const sessions = useDomainObject(WorkSessions);
	const [busy, setBusy] = useState(false);

	if (setup.status === "preparing") {
		const message = setup.baseBranch
			? `Creating worktree from ${setup.baseBranch}…`
			: "Creating worktree…";
		return (
			<div
				role="status"
				aria-live="polite"
				data-qa-id="session-setup-preparing"
				className="flex min-h-0 flex-1 items-center justify-center p-6"
			>
				<div className="text-muted-foreground flex items-center gap-2.5 text-sm transition-[opacity,transform] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none starting:translate-y-1 starting:opacity-0">
					<Spinner className="size-4" />
					<span>{message}</span>
				</div>
			</div>
		);
	}

	const retry = () => {
		if (!sessions || busy) return;
		setBusy(true);
		void sessions.methods
			.retrySetup({ id: workSession.id })
			.catch(reportFailure("Could not retry worktree setup", "Nothing changed."))
			.finally(() => setBusy(false));
	};

	const remove = () => {
		if (!sessions || busy) return;
		setBusy(true);
		void sessions.methods
			.remove({ id: workSession.id })
			.catch(reportFailure("Could not delete the session", "Nothing changed."))
			.finally(() => setBusy(false));
	};

	return (
		<div
			data-qa-id="session-setup-failed"
			className="flex min-h-0 flex-1 items-center justify-center p-6"
		>
			<Empty className="transition-[opacity,transform] duration-[180ms] ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none starting:translate-y-1 starting:scale-[0.98] starting:opacity-0">
				<EmptyHeader>
					<EmptyMedia variant="icon">
						<TriangleAlertIcon className="text-destructive" />
					</EmptyMedia>
					<EmptyTitle>Could not create worktree</EmptyTitle>
					<EmptyDescription>{setup.error}</EmptyDescription>
				</EmptyHeader>
				<EmptyContent>
					<div className="flex items-center gap-2">
						<Button
							size="sm"
							onClick={retry}
							disabled={busy || !sessions}
							className="active:scale-[0.97]"
						>
							<RotateCwIcon />
							Retry
						</Button>
						<Button
							size="sm"
							variant="outline"
							onClick={remove}
							disabled={busy || !sessions}
							className="active:scale-[0.97]"
						>
							<Trash2Icon />
							Delete session
						</Button>
					</div>
				</EmptyContent>
			</Empty>
		</div>
	);
}
