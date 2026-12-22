import { FolderXIcon } from "lucide-react";
import { createContext, use, useState, type FC, type ReactNode } from "react";

import { useDomainObject } from "@kilo-desktop/kernel/web";
import { WorkSessions } from "@kilo-desktop/plugin-work-sessions/contracts";
import { Alert, AlertDescription, AlertTitle } from "@kilo-desktop/ui/components/alert";
import { Button } from "@kilo-desktop/ui/components/button";

export interface WorkFolder {
	/** Why the folder couldn't be recreated, until a later try succeeds. */
	readonly problem: string | null;
	/** Recreates the work session's worktree when its folder is gone; rejects when it can't be. */
	readonly prepare: () => Promise<void>;
}

const WorkFolderContext = createContext<WorkFolder>({
	problem: null,
	prepare: async () => undefined,
});

export const useWorkFolder = () => use(WorkFolderContext);

export function useWorkFolderOf(workSessionId: string | null): WorkFolder {
	const workSessions = useDomainObject(WorkSessions);
	const [problem, setProblem] = useState<string | null>(null);
	const prepare = async () => {
		if (!workSessions || !workSessionId) return;
		try {
			await workSessions.methods.restoreCopy({ id: workSessionId });
			setProblem(null);
		} catch (error) {
			setProblem(error instanceof Error ? error.message : String(error));
			throw error;
		}
	};
	return { problem, prepare };
}

export const WorkFolderProvider: FC<{ value: WorkFolder; children: ReactNode }> = ({
	value,
	children,
}) => <WorkFolderContext value={value}>{children}</WorkFolderContext>;

/** Above the composer once a send found the chat's folder gone and it couldn't be recreated. */
export const MissingFolderNotice: FC = () => {
	const { problem, prepare } = useWorkFolder();
	const [checking, setChecking] = useState(false);
	if (problem === null) return null;
	const check = () => {
		setChecking(true);
		void prepare()
			.catch(() => undefined)
			.finally(() => setChecking(false));
	};
	return (
		<Alert variant="danger" className="mb-2" data-qa-id="kilo-missing-folder">
			<FolderXIcon />
			<AlertTitle>Workspace folder missing</AlertTitle>
			<AlertDescription className="flex flex-col items-start gap-2">
				<span className="break-words">{problem}</span>
				<Button
					type="button"
					size="xs"
					variant="outline"
					disabled={checking}
					onClick={check}
					data-qa-id="kilo-missing-folder-check"
				>
					{checking ? "Checking…" : "Check again"}
				</Button>
			</AlertDescription>
		</Alert>
	);
};
