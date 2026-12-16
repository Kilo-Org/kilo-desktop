import { useQuery } from "@tanstack/react-query";
import { GitBranchIcon } from "lucide-react";

import { useDomainObject, useDomainObjectState } from "@kilo-desktop/kernel/web";
import type { ComposerContext } from "@kilo-desktop/plugin-chat/contracts";
import { WorkSessions } from "@kilo-desktop/plugin-work-sessions/contracts";

import { Repository } from "../../contracts";
import { branchesQuery, repositoryTypeQuery } from "../shared/repository-queries";
import { InitializeGitButton } from "./InitializeGitButton";

type Probe =
	| { readonly kind: "missing" }
	| { readonly kind: "branch"; readonly branch: string }
	| { readonly kind: "other" };

/**
 * What the footer shows for a directory: its repository's branch ("Detached
 * HEAD" without one), or that there is no repository. Read from the window's
 * repository cache, which the repository watcher refreshes when HEAD or the
 * refs change (a checkout anywhere), a worktree's branch is renamed, `init`
 * runs or the window regains focus.
 */
function useBranchProbe(directory: string): Probe | null {
	const repository = useDomainObject(Repository);
	const type = useQuery(repositoryTypeQuery(repository, directory));
	const regular = type.data?.kind === "regular";
	const branches = useQuery({
		...branchesQuery(repository, directory),
		enabled: repository !== null && regular,
	});
	if (type.isError) return { kind: "other" };
	if (!type.data) return null;
	if (type.data.kind === "missing") return { kind: "missing" };
	if (!regular || branches.isError) return { kind: "other" };
	if (branches.data === undefined) return null;
	if (!branches.data) return { kind: "other" };
	return { kind: "branch", branch: branches.data.currentBranch ?? "Detached HEAD" };
}

function BranchLabel({
	directory,
	knownBranch,
}: {
	directory: string;
	knownBranch: string | null;
}) {
	const probe = useBranchProbe(directory);
	if (probe?.kind === "missing") {
		return (
			<InitializeGitButton
				directory={directory}
				qaId="git-init-thread-button"
				className="text-foreground/70"
			/>
		);
	}
	const branch = probe ? (probe.kind === "branch" ? probe.branch : null) : knownBranch;
	if (!branch) return null;
	return (
		<span
			data-qa-id="git-branch-label"
			aria-label={`Branch ${branch}`}
			title={branch}
			className="text-foreground/70 flex h-7 min-w-0 items-center gap-1.5 text-xs transition-opacity duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none starting:opacity-0"
		>
			<GitBranchIcon className="text-foreground/40 size-3 shrink-0" aria-hidden />
			<span className="truncate">{branch}</span>
		</span>
	);
}

/**
 * The branch of the folder a chat works in (its worktree when it has one),
 * under the composer; "Initialize Git" when the folder is not a repository.
 * Hidden until the branch is known. Rendered over the window's repository
 * cache (`withRepositoryQueries`).
 */
export function GitBranchFooter({ directory, workSessionId }: ComposerContext) {
	const knownBranch =
		useDomainObjectState(WorkSessions, (state) =>
			workSessionId
				? (state.workSessions.find((session) => session.id === workSessionId)?.branch ?? null)
				: null,
		) ?? null;
	if (!directory) return null;
	return <BranchLabel directory={directory} knownBranch={knownBranch} />;
}
