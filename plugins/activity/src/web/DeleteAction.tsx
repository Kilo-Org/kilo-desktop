import { Trash2Icon } from "lucide-react";
import { useState } from "react";

import { useDomainObject, useDomainObjectState } from "@kilo-desktop/kernel/web";
import { isOrphanedCopySession, WorkSessions } from "@kilo-desktop/plugin-work-sessions/contracts";
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
	AlertDialogTrigger,
} from "@kilo-desktop/ui/components/alert-dialog";
import { Button } from "@kilo-desktop/ui/components/button";
import { toast } from "@kilo-desktop/ui/components/sonner";

import { Tasks } from "../contracts";
import type { Item } from "./items";
import { reportFailure } from "./report-failure";

function consequence({ card, session }: Item) {
	if (session)
		return card
			? "This permanently deletes the task, its session and the session's history."
			: "This permanently deletes the session and its history.";
	return card?.manual
		? "This permanently deletes the task and its attachments."
		: "Kilo won't suggest this task again. Nothing changes where it was found.";
}

/** Deletes an item for good, after asking, with its work session when it has one. */
export function DeleteAction({ item }: { readonly item: Item }) {
	const { id, title, card, session } = item;
	const tasks = useDomainObject(Tasks);
	const [open, setOpen] = useState(false);
	const lastInWorktree =
		useDomainObjectState(
			WorkSessions,
			({ workSessions }) => !!session && isOrphanedCopySession(workSessions, session.id),
		) ?? false;
	const label = card ? "Delete task" : "Delete session";
	const remove = (worktree?: "keep" | "delete") => {
		setOpen(false);
		void tasks?.methods
			.remove({ id, ...(worktree && { worktree }) })
			.then(({ worktreeError }) => {
				if (worktreeError !== undefined)
					toast.error("Could not remove worktree", {
						description: worktreeError || "The worktree was left in place.",
					});
			})
			.catch(reportFailure("Could not delete this"));
	};
	return (
		<AlertDialog open={open} onOpenChange={setOpen}>
			<AlertDialogTrigger
				data-qa-id={`activity-delete-${id}`}
				render={<Button size="icon-sm" variant="ghost" />}
				aria-label={label}
				title={label}
			>
				<Trash2Icon aria-hidden />
			</AlertDialogTrigger>
			<AlertDialogContent>
				<AlertDialogHeader>
					<AlertDialogTitle>Delete “{title}”?</AlertDialogTitle>
					<AlertDialogDescription>
						{consequence(item)}
						{lastInWorktree &&
							` Deleting the worktree${session?.branch ? ` for ${session.branch}` : ""} also loses its uncommitted changes and unpushed commits.`}
					</AlertDialogDescription>
				</AlertDialogHeader>
				<AlertDialogFooter>
					<AlertDialogCancel>Cancel</AlertDialogCancel>
					{lastInWorktree && (
						<AlertDialogAction
							data-qa-id={`activity-delete-keep-worktree-${id}`}
							onClick={() => remove("keep")}
						>
							Keep worktree
						</AlertDialogAction>
					)}
					<AlertDialogAction
						variant="destructive"
						data-qa-id={`activity-confirm-delete-${id}`}
						onClick={() => remove(lastInWorktree ? "delete" : undefined)}
					>
						{lastInWorktree ? "Delete with worktree" : "Delete"}
					</AlertDialogAction>
				</AlertDialogFooter>
			</AlertDialogContent>
		</AlertDialog>
	);
}
