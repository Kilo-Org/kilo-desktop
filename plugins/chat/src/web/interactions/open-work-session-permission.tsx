import type { Contribution } from "@kilo-desktop/kernel";
import { useExtensions } from "@kilo-desktop/kernel/web";
import {
	PaneKind,
	readOpenWorkSessionArgs,
	type OpenWorkSessionInput,
	type OpenWorkSessionPane,
} from "@kilo-desktop/plugin-work-sessions/contracts";

import type { PermissionDetailProps, PermissionRendererImplementation } from "../../contracts";
import { DetailRow } from "./permission-detail-row";

function isolationLabel({ isolation, baseBranch }: Partial<OpenWorkSessionInput>): string {
	if (isolation === "local") return "This workspace's own checkout";
	const worktree = `New worktree from ${baseBranch ?? "the default branch"}`;
	return isolation || baseBranch ? worktree : `${worktree}, if this is a Git repository`;
}

function paneLabel(
	pane: OpenWorkSessionPane,
	kinds: readonly Contribution<typeof PaneKind>[],
): string {
	if ("url" in pane) return pane.url;
	if ("file" in pane) return pane.file;
	const kind = kinds.find(({ key }) => key === pane.kind || key.endsWith(`/${pane.kind}`));
	return kind?.metadata.title ?? pane.kind;
}

/** What an `open_work_session` request will create and open, before the user approves. */
export function OpenWorkSessionPermissionDetail({ request }: PermissionDetailProps) {
	const kinds = useExtensions(PaneKind);
	const input = readOpenWorkSessionArgs(request.args);
	const panes = (input.panes ?? []).map((pane) => paneLabel(pane, kinds));
	return (
		<div
			className="border-input dark:bg-input/20 grid min-w-0 gap-1.5 rounded-lg border bg-transparent px-3 py-2.5"
			data-qa-id="open-work-session-permission-detail"
		>
			<DetailRow label="Runs in">{isolationLabel(input)}</DetailRow>
			<DetailRow label="Tabs">
				{panes.length === 0 ? (
					"None (empty session)"
				) : (
					<ul className="grid gap-0.5">
						{[...new Set(panes)].map((label) => {
							const count = panes.filter((other) => other === label).length;
							return (
								<li key={label} className="break-all">
									{count > 1 ? `${label} × ${count}` : label}
								</li>
							);
						})}
					</ul>
				)}
			</DetailRow>
			{input.show ? <DetailRow label="Focus">Switch to the new session</DetailRow> : null}
		</div>
	);
}

export const openWorkSessionPermissionRenderer: PermissionRendererImplementation = {
	permissionTitle: (request) => {
		const { title } = readOpenWorkSessionArgs(request.args);
		return title ? `open session “${title}”` : "open a new session";
	},
	PermissionDetail: OpenWorkSessionPermissionDetail,
	showPatterns: () => false,
	allowAlways: () => false,
};
