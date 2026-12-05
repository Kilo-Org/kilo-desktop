import type { PaneListDetailProps } from "@kilo-desktop/plugin-work-sessions/contracts";

import { filePanePath } from "../contracts/index.js";

function relativeParentDir(filePath: string, root: string | null): string | null {
	const normalizedFile = filePath.replaceAll("\\", "/");
	const lastSlash = normalizedFile.lastIndexOf("/");
	if (lastSlash <= 0) return null;
	const dir = normalizedFile.slice(0, lastSlash);
	if (root) {
		const normalizedRoot = root.replaceAll("\\", "/").replace(/\/+$/, "");
		if (dir === normalizedRoot) return null;
		if (dir.startsWith(`${normalizedRoot}/`)) return dir.slice(normalizedRoot.length + 1);
	}
	const parts = dir.split("/").filter(Boolean);
	return parts.slice(-3).join("/") || null;
}

/** Relative parent directory shown beside a file tab in the unfolded session list. */
export function FilePaneListDetail({ workSession, pane }: PaneListDetailProps) {
	const path = filePanePath(pane);
	if (!path) return null;
	const detail = relativeParentDir(path, workSession.directory);
	if (!detail) return null;
	return <span className="truncate">{detail}</span>;
}
