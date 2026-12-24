import { EllipsisIcon, FileTextIcon, PencilIcon, PlusIcon, Trash2Icon, XIcon } from "lucide-react";
import { useState, type FormEvent } from "react";

import type { MemoryNote } from "@kilo-desktop/plugin-core/contracts";

import { Button } from "@kilo-desktop/ui/components/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@kilo-desktop/ui/components/dialog";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@kilo-desktop/ui/components/dropdown-menu";
import { FieldError } from "@kilo-desktop/ui/components/field";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@kilo-desktop/ui/components/select";
import { Switch } from "@kilo-desktop/ui/components/switch";
import { Textarea } from "@kilo-desktop/ui/components/textarea";
import {
	SettingsPageHeader,
	SettingsSection,
} from "@kilo-desktop/ui/components/settings-page-header";
import { cn } from "@kilo-desktop/ui/lib/utils";

import type { InstructionFile, Workspace } from "../../../contracts";
import { SettingsGroup, SUMMARY_CARD_SURFACE, SummaryCard } from "./settings-ui";
import { MemoryDefaultsRows } from "./MemoryDefaultsRows";
import { useInstructionFiles } from "./useInstructionFiles";
import { useProjectMemory } from "./useProjectMemory";
import { OriginLabel } from "./WorkspaceModels";
import { timeAgo, useNow } from "./WorkspacePermissions";
import { GlobalSettingsLink } from "./settings-scope";

const GROUP_LABELS: Record<MemoryNote["group"], string> = {
	project: "Project",
	environment: "Environment",
	corrections: "Corrections",
};

type Editing = { note?: MemoryNote };

/**
 * Workspace settings → Memory & Instructions: Kilo's memory notes for this
 * workspace (kept on this computer, outside the repo), then what agents read
 * and use: the memory model, instruction files and the commit message
 * prompt, each from this workspace or inherited from global settings.
 */
export function WorkspaceMemoryInstructions({ workspace }: { workspace: Workspace }) {
	const scope = { kind: "workspace", workspace } as const;
	const instructions = useInstructionFiles(scope);
	const memory = useProjectMemory(workspace);
	const now = useNow(60_000);
	const [editing, setEditing] = useState<Editing | null>(null);
	const enabled = memory.memory?.enabled ?? false;
	const notes = memory.memory?.notes ?? [];

	return (
		<div className="flex min-w-0 flex-col gap-6">
			<SettingsPageHeader
				title="Memory & Instructions"
				description="Notes agents keep about this project and read at the start of every session."
			/>
			<SettingsSection
				title={
					<span className="flex items-center gap-2">
						Memory
						<OriginLabel origin="workspace-only" />
					</span>
				}
				data-qa-id="workspace-memory"
				actions={
					<Button
						type="button"
						size="sm"
						disabled={!memory.memory || memory.busy}
						onClick={() => setEditing({})}
					>
						<PlusIcon data-icon="inline-start" aria-hidden />
						New memory
					</Button>
				}
			>
				<p className="text-muted-foreground -mt-1 flex items-center gap-1 px-4 text-xs">
					Kept on this computer, outside the repo, so git never shares it.
					{memory.reveal ? (
						<button
							type="button"
							onClick={memory.reveal}
							className="text-foreground decoration-foreground/30 underline underline-offset-2"
						>
							Show in folder
						</button>
					) : null}
				</p>
				<ul className={SUMMARY_CARD_SURFACE}>
					<li>
						<SummaryCard.Row>
							<SummaryCard.Content>
								<SummaryCard.Title>Use memory</SummaryCard.Title>
								<SummaryCard.Description className="line-clamp-none">
									Agents read these notes at the start of a session and can add to them
								</SummaryCard.Description>
							</SummaryCard.Content>
							<SummaryCard.Actions>
								<Switch
									aria-label="Use memory"
									checked={enabled}
									disabled={!memory.memory || memory.busy}
									onCheckedChange={(on) => void memory.setEnabled(on)}
								/>
							</SummaryCard.Actions>
						</SummaryCard.Row>
					</li>
					{memory.memory && notes.length === 0 ? (
						<li className="text-muted-foreground px-4 py-3 text-sm">
							{enabled
								? "No notes yet. Agents add them as they learn about the project, or add one with New memory."
								: "Memory is off in this workspace. Turn it on, or add a note with New memory."}
						</li>
					) : null}
					{notes.map((note) => (
						<MemoryNoteRow
							key={note.id}
							note={note}
							now={now}
							muted={!enabled}
							onEdit={() => setEditing({ note })}
							onForget={() => void memory.forget(note.key)}
						/>
					))}
				</ul>
				{!editing && memory.error ? <FieldError>{memory.error}</FieldError> : null}
			</SettingsSection>
			<SettingsGroup title="Instructions">
				<SummaryCard.Group>
					<MemoryDefaultsRows
						scope={scope}
						between={
							<InstructionFilesField
								files={instructions.files}
								canAdd={instructions.canAdd}
								onAdd={() => void instructions.addFiles()}
								onRemove={instructions.removeFile}
							/>
						}
					/>
				</SummaryCard.Group>
				{instructions.error ? <FieldError>{instructions.error}</FieldError> : null}
			</SettingsGroup>
			{editing ? (
				<MemoryNoteDialog
					{...(editing.note ? { note: editing.note } : {})}
					onSave={async (text, group) => {
						if (!enabled && !(await memory.setEnabled(true))) return;
						if (await memory.save(text, group, editing.note?.key)) setEditing(null);
					}}
					onClose={() => {
						memory.resetChange();
						setEditing(null);
					}}
					enabled={enabled}
					error={memory.error}
					busy={memory.busy}
				/>
			) : null}
		</div>
	);
}

function MemoryNoteRow({
	note,
	now,
	muted,
	onEdit,
	onForget,
}: {
	note: MemoryNote;
	now: number;
	muted: boolean;
	onEdit(): void;
	onForget(): void;
}) {
	return (
		<li data-qa-id="memory-note" className={cn(muted && "opacity-60")}>
			<SummaryCard.Row role="group" aria-label={note.text}>
				<SummaryCard.Icon>
					<FileTextIcon aria-hidden />
				</SummaryCard.Icon>
				<SummaryCard.Content>
					<SummaryCard.Title className="truncate" title={note.text}>
						{note.text}
					</SummaryCard.Title>
					<SummaryCard.Description>
						{[GROUP_LABELS[note.group], note.section].filter(Boolean).join(" · ")}
					</SummaryCard.Description>
				</SummaryCard.Content>
				<SummaryCard.Actions className="gap-2">
					{note.updatedAt ? (
						<span className="text-muted-foreground text-xs whitespace-nowrap">
							Edited {timeAgo(note.updatedAt, now)}
						</span>
					) : null}
					<DropdownMenu>
						<DropdownMenuTrigger
							render={<Button type="button" variant="ghost" size="icon-sm" />}
							aria-label="Memory note actions"
						>
							<EllipsisIcon />
						</DropdownMenuTrigger>
						<DropdownMenuContent align="end" className="w-40">
							<DropdownMenuItem onClick={onEdit}>
								<PencilIcon />
								Edit
							</DropdownMenuItem>
							<DropdownMenuItem variant="destructive" onClick={onForget}>
								<Trash2Icon />
								Forget
							</DropdownMenuItem>
						</DropdownMenuContent>
					</DropdownMenu>
				</SummaryCard.Actions>
			</SummaryCard.Row>
		</li>
	);
}

function MemoryNoteDialog({
	note,
	enabled,
	error,
	busy,
	onSave,
	onClose,
}: {
	note?: MemoryNote;
	enabled: boolean;
	error: string | null;
	busy: boolean;
	onSave(text: string, group: MemoryNote["group"]): void;
	onClose(): void;
}) {
	const [text, setText] = useState(note?.text ?? "");
	const [group, setGroup] = useState<MemoryNote["group"]>(note?.group ?? "project");
	const items = (Object.keys(GROUP_LABELS) as MemoryNote["group"][]).map((value) => ({
		value,
		label: GROUP_LABELS[value],
	}));
	const submit = (event: FormEvent) => {
		event.preventDefault();
		if (text.trim()) onSave(text.trim(), group);
	};
	return (
		<Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
			<DialogContent className="sm:max-w-md" data-qa-id="memory-note-dialog">
				<form onSubmit={submit} className="grid gap-4">
					<DialogHeader>
						<DialogTitle>{note ? "Edit memory" : "New memory"}</DialogTitle>
						<DialogDescription>
							{enabled
								? "One fact agents should know about this project."
								: "Saving this note will turn on memory for this workspace."}
						</DialogDescription>
					</DialogHeader>
					<Textarea
						aria-label="Memory"
						disabled={busy}
						autoFocus
						value={text}
						onChange={(event) => setText(event.target.value)}
						className="min-h-24"
						placeholder="Tests boot real kernels with createTestKernelPair"
					/>
					<Select
						disabled={busy}
						value={group}
						items={items}
						onValueChange={(next) => next && setGroup(next as MemoryNote["group"])}
					>
						<SelectTrigger aria-label="Kind" className="w-full">
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							{items.map((item) => (
								<SelectItem key={item.value} value={item.value}>
									{item.label}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
					{error ? <FieldError>{error}</FieldError> : null}
					<DialogFooter>
						<Button type="button" variant="outline" disabled={busy} onClick={onClose}>
							Cancel
						</Button>
						<Button type="submit" disabled={busy || !text.trim()}>
							{busy ? "Saving…" : "Save"}
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}

/** Workspace instructions load before global instructions. */
function InstructionFilesField({
	files,
	canAdd,
	onAdd,
	onRemove,
}: {
	files: readonly InstructionFile[] | null;
	canAdd: boolean;
	onAdd(): void;
	onRemove(entry: string): void;
}) {
	return (
		<div className="flex flex-col" data-qa-id="instruction-files">
			<SummaryCard.Row>
				<SummaryCard.Content>
					<SummaryCard.Title>Instruction files</SummaryCard.Title>
					<SummaryCard.Description className="flex items-center gap-1">
						This workspace's files load first, then Global files.
						<GlobalSettingsLink page="memory" label="Open Global instruction files" />
					</SummaryCard.Description>
				</SummaryCard.Content>
				{canAdd ? (
					<SummaryCard.Actions>
						<Button type="button" variant="outline" size="sm" onClick={onAdd}>
							<PlusIcon data-icon="inline-start" aria-hidden />
							Add file
						</Button>
					</SummaryCard.Actions>
				) : null}
			</SummaryCard.Row>
			{files === null ? null : files.length === 0 ? (
				<p className="text-muted-foreground -mt-1 px-4 pb-3 text-sm">
					No instruction files yet. Add an AGENTS.md to the primary folder, or add a file here.
				</p>
			) : (
				<ul className="-mt-1 flex flex-col gap-1 px-4 pb-3">
					{files.map((file) => (
						<InstructionFileRow
							key={`${file.scope}:${file.entry}`}
							file={file}
							onRemove={() => onRemove(file.entry)}
						/>
					))}
				</ul>
			)}
		</div>
	);
}

function InstructionFileRow({ file, onRemove }: { file: InstructionFile; onRemove(): void }) {
	const isGlobal = file.scope === "global";
	const removable = !isGlobal && file.source === "config";
	return (
		<li
			data-qa-id="instruction-file"
			title={
				file.source === "discovered"
					? "Found automatically. Delete or rename the file to stop agents reading it."
					: (file.path ?? file.entry)
			}
			className={cn(
				"flex h-8 items-center gap-2 rounded-md pl-2.5",
				isGlobal ? "bg-foreground/[0.03] pr-2.5" : "bg-foreground/[0.06] pr-1.5",
			)}
		>
			<span
				className={cn(
					"min-w-0 flex-1 truncate font-mono text-xs",
					isGlobal ? "text-muted-foreground" : "text-foreground",
				)}
			>
				{file.entry}
			</span>
			{file.exists === false ? (
				<span className="text-destructive text-xs font-medium">Missing</span>
			) : null}
			<span
				className={cn(
					"flex items-center gap-1.5 text-xs",
					isGlobal ? "text-muted-foreground" : "text-warning",
				)}
			>
				<span
					className={cn(
						"size-1.5 rounded-full",
						isGlobal ? "border-muted-foreground border-[1.5px]" : "bg-warning",
					)}
					aria-hidden
				/>
				{isGlobal ? "Global" : "Workspace"}
			</span>
			{removable ? (
				<Button
					type="button"
					variant="ghost"
					size="icon-xs"
					aria-label={`Remove ${file.entry}`}
					onClick={onRemove}
				>
					<XIcon />
				</Button>
			) : isGlobal ? null : (
				<span className="size-6 shrink-0" aria-hidden />
			)}
		</li>
	);
}
