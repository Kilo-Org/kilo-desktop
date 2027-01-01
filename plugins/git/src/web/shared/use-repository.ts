import { useEffect } from "react";

import type { DomainObjectHandle } from "@kilo-desktop/kernel";
import { useDomainObject, useDomainObjectState } from "@kilo-desktop/kernel/web";

import { Repositories, type RepositoryEntry } from "../../contracts";

/** The repository in `directory` as last read, without asking for it. */
export function useKnownRepository(directory: string | null): RepositoryEntry | undefined {
	return useDomainObjectState(Repositories, (state) =>
		directory ? state.byDirectory[directory] : undefined,
	);
}

export type RepositoriesHandle = DomainObjectHandle<typeof Repositories>;

/** Folders each handle is being asked to read, so views showing the same one ask once. */
const asking = new WeakMap<RepositoriesHandle, Set<string>>();

/** Has `directory` read again, unless that was asked and not answered yet. */
export function refreshRepository(repositories: RepositoriesHandle, directory: string): void {
	const directories = asking.get(repositories) ?? new Set();
	asking.set(repositories, directories);
	if (directories.has(directory)) return;
	directories.add(directory);
	void repositories.methods
		.refresh({ directory })
		.catch(() => undefined)
		.finally(() => directories.delete(directory));
}

/**
 * The repository in `directory`, for a view that shows it: read when it hasn't
 * been yet or couldn't be, and again when the window regains focus, for changes the file
 * watcher missed. Undefined until it is read, and without git.
 */
export function useRepository(directory: string | null): RepositoryEntry | undefined {
	const repositories = useDomainObject(Repositories);
	const entry = useKnownRepository(directory);
	const unread = entry === undefined || entry.kind === "unavailable";
	useEffect(() => {
		if (!repositories || !directory) return;
		const onFocus = () => refreshRepository(repositories, directory);
		if (unread) onFocus();
		window.addEventListener("focus", onFocus);
		return () => window.removeEventListener("focus", onFocus);
	}, [repositories, directory, unread]);
	return entry;
}
