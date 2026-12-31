import { CheckIcon, GitBranchIcon } from "lucide-react";

import { useDomainObjectState } from "@kilo-desktop/kernel/web";
import type { ComposerContext } from "@kilo-desktop/plugin-chat/contracts";
import { WorkSessions } from "@kilo-desktop/plugin-work-sessions/contracts";
import { Tooltip, TooltipContent, TooltipTrigger } from "@kilo-desktop/ui/components/tooltip";
import { useCopyConfirmation } from "@kilo-desktop/ui/hooks/use-copy-to-clipboard";

import { useCopyText } from "../changes/use-copy-text";
import { useRepository } from "../shared/use-repository";
import { InitializeGitButton } from "./InitializeGitButton";

type Probe =
	| { readonly kind: "missing" }
	| { readonly kind: "branch"; readonly branch: string }
	| { readonly kind: "detached" }
	| { readonly kind: "other" };

/** What the footer shows for a directory: its repository's branch, or that there is no repository. */
function useBranchProbe(directory: string): Probe | null {
	const repository = useRepository(directory);
	if (!repository) return null;
	if (repository.kind === "missing") return { kind: "missing" };
	if (repository.kind !== "regular") return { kind: "other" };
	return repository.branch ? { kind: "branch", branch: repository.branch } : { kind: "detached" };
}

/** The branch of the worktree at `directory`, as its work session records it. */
function useWorktreeBranch(directory: string): string | null {
	const branch = useDomainObjectState(
		WorkSessions,
		({ workSessions }) =>
			workSessions.find((session) => session.directory === directory && session.branch)?.branch,
	);
	return branch ?? null;
}

function CopyableBranchLabel({ branch }: { branch: string }) {
	const writeText = useCopyText();
	const [isCopied, copyToClipboard] = useCopyConfirmation(writeText, { value: branch });
	return (
		<Tooltip>
			<TooltipTrigger
				closeOnClick={false}
				render={
					<button
						type="button"
						data-qa-id="git-branch-label"
						aria-label={isCopied ? "Copied" : `Branch ${branch}`}
						className="text-foreground/70 hover:text-foreground focus-visible:ring-ring/50 -mx-1 flex h-7 min-w-0 items-center gap-1.5 rounded-md px-1 text-xs transition-[color,background-color,transform] duration-150 outline-none select-none hover:bg-(color:--ghost-hover) focus-visible:ring-2 focus-visible:ring-inset active:scale-[0.98] motion-reduce:transition-none motion-reduce:active:scale-100"
						onClick={() => copyToClipboard(branch)}
						onMouseDown={(event) => event.preventDefault()}
					/>
				}
			>
				{isCopied ? (
					<CheckIcon
						className="text-foreground/70 animate-in fade-in zoom-in-50 size-3 shrink-0 duration-200"
						aria-hidden
					/>
				) : (
					<GitBranchIcon className="text-foreground/40 size-3 shrink-0" aria-hidden />
				)}
				<span className="truncate">{branch}</span>
			</TooltipTrigger>
			<TooltipContent className="break-all">
				{isCopied ? "Copied" : `Copy ${branch}`}
			</TooltipContent>
		</Tooltip>
	);
}

function BranchLabel({ directory }: { directory: string }) {
	const probed = useBranchProbe(directory);
	const worktreeBranch = useWorktreeBranch(directory);
	// A removed worktree comes back on its branch with the next message.
	const probe: Probe | null =
		probed?.kind === "missing" && worktreeBranch
			? { kind: "branch", branch: worktreeBranch }
			: probed;
	if (!probe) return null;
	if (probe.kind === "missing") {
		return (
			<InitializeGitButton
				directory={directory}
				qaId="git-init-thread-button"
				className="text-foreground/70"
			/>
		);
	}
	if (probe.kind === "detached") {
		return (
			<span
				data-qa-id="git-branch-label"
				aria-label="Branch Detached HEAD"
				title="Detached HEAD"
				className="text-foreground/70 flex h-7 min-w-0 items-center gap-1.5 text-xs"
			>
				<GitBranchIcon className="text-foreground/40 size-3 shrink-0" aria-hidden />
				<span className="truncate">Detached HEAD</span>
			</span>
		);
	}
	if (probe.kind !== "branch") return null;
	return <CopyableBranchLabel branch={probe.branch} />;
}

/**
 * The branch of the folder a chat works in (its worktree when it has one),
 * under the composer; "Initialize Git" when the folder is not a repository.
 * Hidden until the branch is known. Rendered over the window's repository
 * cache (`withRepositoryQueries`), which Initialize Git refreshes.
 */
export function GitBranchFooter({ directory }: ComposerContext) {
	if (!directory) return null;
	return <BranchLabel directory={directory} />;
}
