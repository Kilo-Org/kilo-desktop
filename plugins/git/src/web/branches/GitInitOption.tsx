import type { NewWorkSessionOptionProps } from "@kilo-desktop/plugin-work-sessions/contracts";

import { useRepository } from "../shared/use-repository";
import { InitializeGitButton } from "./InitializeGitButton";

/** The New Session page's `setup` option: Initialize Git for a folder that is not a repository. */
export function GitInitOption({ directory, disabled, onChanged }: NewWorkSessionOptionProps) {
	const repository = useRepository(directory);
	if (repository?.kind !== "missing") return null;
	return (
		<InitializeGitButton
			directory={directory}
			qaId="git-init-new-session-button"
			disabled={disabled}
			onInitialized={onChanged}
		/>
	);
}
