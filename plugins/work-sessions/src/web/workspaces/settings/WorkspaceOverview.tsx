import {
	ChevronRightIcon,
	FileBracesIcon,
	FolderIcon,
	FolderXIcon,
	PlusIcon,
	XIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";

import { Button } from "@kilo-desktop/ui/components/button";
import { FieldError } from "@kilo-desktop/ui/components/field";
import { Input } from "@kilo-desktop/ui/components/input";
import { SettingsPageHeader } from "@kilo-desktop/ui/components/settings-page-header";
import { SummaryCard } from "@kilo-desktop/ui/components/summary-card";
import { cn } from "@kilo-desktop/ui/lib/utils";

import type { Workspace, WorkspaceConfigOverride, WorkspaceFolder } from "../../../contracts";
import { workspaceGlyphStyle } from "../workspace-glyph-style";
import { WorkspaceIdentityColorPicker } from "../WorkspaceIdentityColorPicker";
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
				<div className="bg-card overflow-hidden rounded-lg border">
					<SummaryCard.Row className="border-border border-b">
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
				</div>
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
						"bg-card overflow-hidden rounded-lg border transition-colors",
						isDragging && "border-primary-ink bg-primary/5 border-dashed",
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
							className="hover:bg-state-hover flex w-full items-center gap-2 px-3 py-2.5 text-sm font-medium transition-colors"
						>
							<PlusIcon className="size-3.5" aria-hidden />
							Add folder
						</button>
					) : (
						<p className="text-muted-foreground px-3 py-2.5 text-sm">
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
		<section className="flex flex-col gap-4" data-qa-id="workspace-config-file">
			<h2 className="text-sm font-medium">Config file</h2>
			<div className="bg-card flex items-center gap-2.5 rounded-lg border p-3">
				<span className="flex size-8 shrink-0 items-center justify-center rounded-md border">
					<FileBracesIcon className="size-4" aria-hidden />
				</span>
				<div className="flex min-w-0 flex-1 flex-col gap-0.5">
					{file ? (
						<>
							<span className="truncate font-mono text-sm font-medium" title={file.path}>
								{file.displayPath}
							</span>
							<span className="text-muted-foreground text-xs">
								{file.tracked
									? "Tracked by git. Changes here become team policy once committed."
									: "Not tracked by git, so only you get these settings."}
							</span>
						</>
					) : (
						<>
							<span className="text-sm font-medium">No kilo.json</span>
							<span className="text-muted-foreground text-xs">
								This workspace follows Global Defaults for everything.
							</span>
						</>
					)}
				</div>
				{file && onReveal ? (
					<Button type="button" variant="outline" size="sm" onClick={() => onReveal(file.path)}>
						Show in folder
					</Button>
				) : null}
			</div>
		</section>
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
		<section className="flex flex-col gap-4" data-qa-id="workspace-config-overrides">
			<h2 className="text-sm font-medium">Different from Global Defaults</h2>
			{error ? <FieldError>{error}</FieldError> : null}
			{overrides.length === 0 ? (
				error ? null : (
					<p className="text-muted-foreground bg-card rounded-lg border px-3 py-3 text-sm">
						Nothing yet. Every setting comes from Global Defaults.
					</p>
				)
			) : (
				<ul className="bg-card overflow-hidden rounded-lg border">
					{overrides.map((override) => (
						<li
							key={`${override.page}:${override.setting}`}
							className="border-border border-b last:border-b-0"
						>
							<button
								type="button"
								aria-label={`${override.setting}: ${override.value}`}
								onClick={() => onOpenPage(override.page)}
								className="hover:bg-state-hover group flex h-11 w-full items-center gap-2.5 px-3 text-left transition-colors"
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
		</section>
	);
}

function SettingsGroup({
	title,
	description,
	children,
}: {
	title: string;
	description: string;
	children: ReactNode;
}) {
	return (
		<section className="flex flex-col gap-4">
			<div className="flex flex-col gap-0.5">
				<h2 className="text-sm font-medium">{title}</h2>
				<p className="text-muted-foreground text-sm leading-snug">{description}</p>
			</div>
			{children}
		</section>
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
		<SummaryCard.Row role="listitem" className="border-border border-b">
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
