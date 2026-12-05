import { useQuery } from "@tanstack/react-query";

import { useDomainObject } from "@kilo-desktop/kernel/web";
import type { PaneListDetailProps } from "@kilo-desktop/plugin-work-sessions/contracts";

import { Repository } from "../../contracts";
import { useWorkSessionDirectory } from "../pull-requests/use-pull-request";
import {
	repositoryTypeQuery,
	statusQuery,
	workingTreeStatsQuery,
} from "../shared/repository-queries";

/** Inline diff counts (`+214 −38 · 9 files`) shown beside a Changes tab in the unfolded session list. */
export function ChangesListDetail({ workSession }: PaneListDetailProps) {
	const repository = useDomainObject(Repository);
	const directory = useWorkSessionDirectory(workSession) ?? "";
	const typeQuery = useQuery(repositoryTypeQuery(repository, directory));
	const isRepo = repository !== null && directory !== "" && typeQuery.data?.kind === "regular";
	const stats = useQuery({ ...workingTreeStatsQuery(repository, directory), enabled: isRepo });
	const status = useQuery({ ...statusQuery(repository, directory), enabled: isRepo });

	const fileCount = status.data?.workingDirectory.files.length ?? 0;
	const additions = stats.data?.additions ?? 0;
	const deletions = stats.data?.deletions ?? 0;
	if (fileCount === 0 && additions === 0 && deletions === 0) return null;

	return (
		<span className="truncate">
			{additions > 0 || deletions > 0 ? (
				<>
					<span className="text-success">+{additions}</span>{" "}
					<span className="text-destructive">−{deletions}</span>
					{fileCount > 0 ? " · " : null}
				</>
			) : null}
			{fileCount > 0 ? `${fileCount} ${fileCount === 1 ? "file" : "files"}` : null}
		</span>
	);
}
