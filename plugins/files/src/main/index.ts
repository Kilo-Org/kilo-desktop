import { createFilesMainEntry } from "./entry";

export { createFilesMainEntry, type FilesMainOptions } from "./entry";
export type { ExternalEditorLauncher } from "./provide-external-editors";

/** kilo.files' main entry: files on disk, external editors on the PATH. */
export const filesMainEntry = createFilesMainEntry();
