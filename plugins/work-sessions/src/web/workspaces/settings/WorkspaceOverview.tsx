import {
	ChevronRightIcon,
	FileBracesIcon,
	FolderIcon,
	FolderXIcon,
	PlusIcon,
	XIcon,
} from "lucide-react";
import { useState } from "react";

import { Button } from "@kilo-desktop/ui/components/button";
import { FieldError } from "@kilo-desktop/ui/components/field";
import { Input } from "@kilo-desktop/ui/components/input";
import { SettingsPageHeader } from "@kilo-desktop/ui/components/settings-page-header";
import { cn } from "@kilo-desktop/ui/lib/utils";

import type { Workspace, WorkspaceConfigOverride, WorkspaceFolder } from "../../../contracts";
import { workspaceGlyphStyle } from "../workspace-glyph-style";
import { WorkspaceIdentityColorPicker } from "../WorkspaceIdentityColorPicker";
import { SettingsGroup, SUMMARY_CARD_SURFACE, SummaryCard } from "./settings-ui";
import { useWorkspaceConfig } from "./useWorkspaceConfig";
import { useWorkspaceSettings } from "./useWorkspaceSettings";

const folderName = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path;

type ConfigPage = WorkspaceConfigOverride["page"];

/**
 * Workspace settings → Overview: the workspace's name, identity colour and
 * folders, its kilo.json, and the settings that kilo.json overrides.
 */
export function WorkspaceOverview({
	workspace,
	unavailableFolderIds,
	pageTitles,
	onOpenPage,
}: {
	workspace: Workspace;
	unavailableFolderIds: readonly string[];
	pageTitles: Readonly<Record<ConfigPage, string>>;
	onOpenPage(page: ConfigPage): void;
}) {
	const settings = useWorkspaceSettings(workspace);
	const config = useWorkspaceConfig(workspace);
	const unavailable = new Set(unavailableFolderIds);
	const [isDragging, setIsDragging] = useState(false);

	return (
		<div className="flex min-w-0 flex-col gap-6">
			<SettingsPageHeader title="Overview" description={null} />
			<SettingsGroup
				title="Workspace"
				description="Name, color and folders for this workspace, and where its settings are stored. Changes save as you make them."
			>
				<SummaryCard.Group>
					<SummaryCard.Row>
						<SummaryCard.Content>
							<SummaryCard.Title>
								<label htmlFor="workspace-settings-name">Name</label>
							</SummaryCard.Title>
							<SummaryCard.Description>
								Shown in the sidebar and workspace picker
							</SummaryCard.Description>
						</SummaryCard.Content>
						<SummaryCard.Actions>
							<NameInput
								// Remount when the stored name changes so the field shows it.
								key={`${workspace.id}:${workspace.name}`}
								name={workspace.name}
								onCommit={settings.rename}
							/>
						</SummaryCard.Actions>
					</SummaryCard.Row>
					<SummaryCard.Row>
						<SummaryCard.Content>
							<SummaryCard.Title>Identity color</SummaryCard.Title>
							<SummaryCard.Description>
								Tints the folder icon so you can tell workspaces apart
							</SummaryCard.Description>
						</SummaryCard.Content>
						<SummaryCard.Actions>
							<WorkspaceIdentityColorPicker value={workspace.color} onChange={settings.setColor} />
						</SummaryCard.Actions>
					</SummaryCard.Row>
				</SummaryCard.Group>
			</SettingsGroup>
			<SettingsGroup
				title="Folders"
				description={
					settings.canPickDirectories
						? "The primary folder holds kilo.json and is where sessions start. Drop folders here to add them."
						: "The primary folder holds kilo.json and is where sessions start."
				}
			>
				<div
					data-qa-id="workspace-folder-dropzone"
					onDragOver={(event) => {
						event.preventDefault();
						if (settings.canPickDirectories) setIsDragging(true);
					}}
					onDragLeave={(event) => {
						if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
							setIsDragging(false);
						}
					}}
					onDrop={(event) => {
						setIsDragging(false);
						settings.onDrop(event);
					}}
					className={cn(
						SUMMARY_CARD_SURFACE,
						"transition-colors",
						isDragging && "bg-primary/10 ring-primary-ink ring-1 ring-dashed",
					)}
				>
					{workspace.folders.map((folder) => (
						<FolderRow
							key={folder.id}
							folder={folder}
							glyphColor={workspace.color}
							unavailable={unavailable.has(folder.id)}
							isOnlyFolder={workspace.folders.length === 1}
							onMakePrimary={() => settings.makePrimary(folder.path)}
							onRemove={() => settings.removeFolder(folder.path)}
						/>
					))}
					{settings.canPickDirectories ? (
						<button
							type="button"
							onClick={() => void settings.chooseFolders()}
							className="hover:bg-state-hover flex w-full items-center gap-2 px-4 py-3 text-sm font-medium transition-colors"
						>
							<PlusIcon className="size-3.5" aria-hidden />
							Add folder
						</button>
					) : (
						<p className="text-muted-foreground px-4 py-3 text-sm">
							Adding folders requires the desktop app.
						</p>
					)}
				</div>
				{settings.error ? <FieldError>{settings.error}</FieldError> : null}
			</SettingsGroup>
			{config.summary ? (
				<>
					<ConfigFileSection file={config.summary.file} onReveal={config.reveal} />
					<OverridesSection
						overrides={config.summary.overrides}
						error={config.summary.error}
						pageTitles={pageTitles}
						onOpenPage={onOpenPage}
					/>
				</>
			) : null}
		</div>
	);
}

function ConfigFileSection({
	file,
	onReveal,
}: {
	file: { path: string; displayPath: string; tracked: boolean } | null;
	onReveal: ((path: string) => void) | undefined;
}) {
	return (
		<SettingsGroup title="Config file" data-qa-id="workspace-config-file">
			<SummaryCard.Group>
				<SummaryCard.Row>
					<SummaryCard.Icon>
						<FileBracesIcon aria-hidden />
					</SummaryCard.Icon>
					<SummaryCard.Content>
						{file ? (
							<>
								<SummaryCard.Title className="truncate font-mono" title={file.path}>
									{file.displayPath}
								</SummaryCard.Title>
								<SummaryCard.Description>
									{file.tracked
										? "Tracked by git. Changes here become team policy once committed."
										: "Not tracked by git, so only you get these settings."}
								</SummaryCard.Description>
							</>
						) : (
							<>
								<SummaryCard.Title>No kilo.json</SummaryCard.Title>
								<SummaryCard.Description>
									This workspace follows Global Defaults for everything.
								</SummaryCard.Description>
							</>
						)}
					</SummaryCard.Content>
					{file && onReveal ? (
						<SummaryCard.Actions>
							<Button type="button" variant="outline" size="sm" onClick={() => onReveal(file.path)}>
								Show in folder
							</Button>
						</SummaryCard.Actions>
					) : null}
				</SummaryCard.Row>
			</SummaryCard.Group>
		</SettingsGroup>
	);
}

function OverridesSection({
	overrides,
	error,
	pageTitles,
	onOpenPage,
}: {
	overrides: readonly WorkspaceConfigOverride[];
	error: string | undefined;
	pageTitles: Readonly<Record<ConfigPage, string>>;
	onOpenPage(page: ConfigPage): void;
}) {
	return (
		<SettingsGroup title="Different from Global Defaults" data-qa-id="workspace-config-overrides">
			{error ? <FieldError>{error}</FieldError> : null}
			{overrides.length === 0 ? (
				error ? null : (
					<p className={cn(SUMMARY_CARD_SURFACE, "text-muted-foreground px-4 py-3 text-sm")}>
						Nothing yet. Every setting comes from Global Defaults.
					</p>
				)
			) : (
				<ul className={SUMMARY_CARD_SURFACE}>
					{overrides.map((override) => (
						<li key={`${override.page}:${override.setting}`}>
							<button
								type="button"
								aria-label={`${override.setting}: ${override.value}`}
								onClick={() => onOpenPage(override.page)}
								className="hover:bg-state-hover group flex h-12 w-full items-center gap-2.5 px-4 text-left transition-colors"
							>
								<span className="w-50 shrink-0 truncate text-sm font-medium">
									{override.setting}
								</span>
								<span className="text-muted-foreground w-37.5 shrink-0 truncate text-xs">
									{pageTitles[override.page]}
								</span>
								<span className="min-w-0 flex-1 truncate text-sm">{override.value}</span>
								<span className="text-info flex w-30 shrink-0 items-center justify-end gap-1.5 text-xs font-medium">
									<span className="bg-info size-1.5 rounded-full" aria-hidden />
									Overridden
									<ChevronRightIcon
										className="text-muted-foreground size-3.5 opacity-0 transition-opacity group-hover:opacity-100"
										aria-hidden
									/>
								</span>
							</button>
						</li>
					))}
				</ul>
			)}
		</SettingsGroup>
	);
}

function NameInput({ name, onCommit }: { name: string; onCommit(name: string): void }) {
	const [draft, setDraft] = useState(name);
	return (
		<Input
			id="workspace-settings-name"
			data-qa-id="workspace-settings-name"
			className="w-70"
			value={draft}
			onChange={(event) => setDraft(event.target.value)}
			onBlur={() => onCommit(draft)}
			onKeyDown={(event) => {
				if (event.key === "Enter") onCommit(draft);
				if (event.key === "Escape" && draft !== name) {
					// Revert instead of closing the dialog.
					event.stopPropagation();
					setDraft(name);
				}
			}}
		/>
	);
}

function FolderRow({
	folder,
	glyphColor,
	unavailable,
	isOnlyFolder,
	onMakePrimary,
	onRemove,
}: {
	folder: WorkspaceFolder;
	glyphColor: string | undefined;
	unavailable: boolean;
	isOnlyFolder: boolean;
	onMakePrimary(): void;
	onRemove(): void;
}) {
	return (
		<SummaryCard.Row role="listitem">
			<SummaryCard.Icon className={cn(unavailable ? "text-warning" : "text-muted-foreground")}>
				{unavailable ? (
					<FolderXIcon />
				) : (
					<FolderIcon style={folder.isPrimary ? workspaceGlyphStyle(glyphColor) : undefined} />
				)}
			</SummaryCard.Icon>
			<SummaryCard.Content>
				<SummaryCard.Title>{folderName(folder.path)}</SummaryCard.Title>
				{unavailable ? (
					<SummaryCard.Description
						className="text-warning line-clamp-none"
						data-qa-id="workspace-folder-unavailable"
					>
						This folder is unavailable. Select its new location or remove it.
					</SummaryCard.Description>
				) : (
					<SummaryCard.Description className="font-mono text-xs" title={folder.path}>
						{folder.path}
					</SummaryCard.Description>
				)}
			</SummaryCard.Content>
			<SummaryCard.Actions className="gap-1">
				{folder.isPrimary ? (
					<span className="bg-primary/10 text-primary flex h-5 items-center rounded-full px-2 text-xs font-medium">
						Primary
					</span>
				) : (
					<Button type="button" variant="secondary" size="xs" onClick={onMakePrimary}>
						Make primary
					</Button>
				)}
				<Button
					type="button"
					variant="ghost"
					size="icon-xs"
					aria-label={`Remove ${folder.path}`}
					disabled={isOnlyFolder}
					onClick={onRemove}
				>
					<XIcon />
				</Button>
			</SummaryCard.Actions>
		</SummaryCard.Row>
	);
}
