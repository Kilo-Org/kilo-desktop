import { useEffect } from "react";

import { useDomainObject, useDomainObjectState } from "@kilo-desktop/kernel/web";

import { Repositories, type RepositoryEntry } from "../../contracts";

/** The repository in `directory` as last read, without asking for it. */
export function useKnownRepository(directory: string | null): RepositoryEntry | undefined {
	return useDomainObjectState(Repositories, (state) =>
		directory ? state.byDirectory[directory] : undefined,
	);
}

/**
 * The repository in `directory`, for a view that shows it: read when it isn't
 * known yet, and again when the window regains focus, for changes the file
 * watcher missed. Undefined until it is read, and without git.
 */
export function useRepository(directory: string | null): RepositoryEntry | undefined {
	const repositories = useDomainObject(Repositories);
	const entry = useKnownRepository(directory);
	const unknown = entry === undefined;
	useEffect(() => {
		if (!repositories || !directory) return;
		const refresh = () => void repositories.methods.refresh({ directory }).catch(() => undefined);
		if (unknown) refresh();
		window.addEventListener("focus", refresh);
		return () => window.removeEventListener("focus", refresh);
	}, [repositories, directory, unknown]);
	return entry;
}
