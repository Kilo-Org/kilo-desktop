import { CircleCheckIcon, FolderIcon } from "lucide-react";
import { useState } from "react";

import { useDomainObject, useDomainObjectState } from "@kilo-desktop/kernel/web";
import {
	WorkspaceConfig,
	Workspaces,
	type WorkspacesState,
} from "@kilo-desktop/plugin-work-sessions/contracts";
import { Button } from "@kilo-desktop/ui/components/button";
import { Checkbox } from "@kilo-desktop/ui/components/checkbox";
import { DialogFooter, DialogTitle } from "@kilo-desktop/ui/components/dialog";
import { FieldError } from "@kilo-desktop/ui/components/field";
import { Spinner } from "@kilo-desktop/ui/components/spinner";
import { Switch } from "@kilo-desktop/ui/components/switch";

const selectWorkspaces = (state: WorkspacesState) => state;

/** Whether the confirmation can offer workspaces: there are some, and their settings can be changed. */
export function useCanChooseWorkspaces(): boolean {
	const config = useDomainObject(WorkspaceConfig);
	const state = useDomainObjectState(Workspaces, selectWorkspaces);
	return Boolean(config && state && state.workspaces.length > 0);
}

/**
 * New agent's confirmation: where to use the agent. Agents in the user's
 * Kilo folder are on in every workspace, so each starts on; turning one off
 * writes `agent.<name>.disable` into that workspace's kilo.json. Sharing
 * saves a copy into each chosen workspace's repo (`.kilo/agent/`), which its
 * team gets once committed.
 */
export function AgentCreatedStep({
	name,
	displayName,
	onShare,
	onDone,
}: {
	name: string;
	displayName: string;
	/** Saves a copy of the agent into a workspace folder's repo. */
	onShare(folder: string): Promise<void>;
	/** Finished: how many workspaces it's on in. */
	onDone(workspacesOn: number): void;
}) {
	const config = useDomainObject(WorkspaceConfig);
	const state = useDomainObjectState(Workspaces, selectWorkspaces);
	const workspaces = state?.workspaces ?? [];
	const [off, setOff] = useState<ReadonlySet<string>>(() => new Set());
	const [share, setShare] = useState(false);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const apply = async () => {
		if (!config) return onDone(workspaces.length);
		setBusy(true);
		setError(null);
		try {
			// Each workspace is its own file, so they can be written at once.
			await Promise.all(
				workspaces.map((workspace) => {
					if (off.has(workspace.id)) {
						return config.methods.setAgentEnabled({
							workspaceId: workspace.id,
							name,
							enabled: false,
						});
					}
					const folder = workspace.folders.find((entry) => entry.isPrimary) ?? workspace.folders[0];
					return share && folder ? onShare(folder.path) : undefined;
				}),
			);
			onDone(workspaces.length - off.size);
		} catch (reason) {
			setError(
				reason instanceof Error && reason.message ? reason.message : "Something went wrong.",
			);
			setBusy(false);
		}
	};

	return (
		<div data-qa-id="agent-created">
			<div className="grid gap-3 px-4 pt-4 pb-4">
				<div className="grid gap-1">
					<DialogTitle className="flex items-center gap-2">
						<CircleCheckIcon className="text-success size-4" aria-hidden />
						Agent created
					</DialogTitle>
					<p className="text-muted-foreground text-[13px] leading-5">
						{displayName} is in your library. Choose where to use it now, or later from a
						workspace's settings.
					</p>
				</div>
				<ul className="divide-border divide-y overflow-hidden rounded-lg border">
					{workspaces.map((workspace) => (
						<li key={workspace.id} className="flex h-9 items-center gap-2.5 px-3">
							<FolderIcon
								className="size-3.5 shrink-0"
								style={workspace.color ? { color: workspace.color } : undefined}
								aria-hidden
							/>
							<span className="min-w-0 truncate text-[13px]">{workspace.name}</span>
							{workspace.id === state?.activeId ? (
								<span className="text-muted-foreground text-xs">Current</span>
							) : null}
							<Switch
								className="ml-auto"
								aria-label={`Use in ${workspace.name}`}
								checked={!off.has(workspace.id)}
								onCheckedChange={(on) =>
									setOff((current) => {
										const next = new Set(current);
										if (on) next.delete(workspace.id);
										else next.add(workspace.id);
										return next;
									})
								}
							/>
						</li>
					))}
				</ul>
				<label className="flex items-center gap-2 text-[13px]">
					<Checkbox checked={share} onCheckedChange={(checked) => setShare(checked === true)} />
					Also share with each repo's team
				</label>
				{share ? (
					<p className="text-muted-foreground -mt-1 pl-6 text-xs">
						Saves a copy in each repo's <code className="font-mono">.kilo/agent</code> folder.
						Commit it to share.
					</p>
				) : null}
				{error ? <FieldError>{error}</FieldError> : null}
			</div>
			<DialogFooter className="mx-0 mb-0 px-4 py-3">
				<Button
					type="button"
					variant="ghost"
					disabled={busy}
					onClick={() => onDone(workspaces.length)}
					className="mr-auto"
				>
					Skip
				</Button>
				<Button type="button" disabled={busy} onClick={() => void apply()}>
					{busy ? <Spinner data-icon="inline-start" aria-hidden /> : null}
					Done
				</Button>
			</DialogFooter>
		</div>
	);
}
