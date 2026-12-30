import { QueryClient } from "@tanstack/react-query";

import type { DomainObjectHandle } from "@kilo-desktop/kernel";

import type { Files } from "@kilo-desktop/plugin-work-sessions/contracts";

export type FilesHandle = DomainObjectHandle<typeof Files>;
export type FileMethods = FilesHandle["methods"];
export type ReadFile = FileMethods["read"];
export type WriteFile = FileMethods["write"];

/** The window's cache of kilo.files reads, keyed `["kilo.files", …]`. */
export function createFilesQueryClient(): QueryClient {
	return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

/** Thrown by reads while kilo.files' main half is missing (the browser). */
export function filesUnavailable(): never {
	throw new Error("Files aren't available here.");
}
