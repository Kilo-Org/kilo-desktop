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
import { SettingsPageHeader } from "@kilo-desktop/ui/components/settings-page-header";
import { cn } from "@kilo-desktop/ui/lib/utils";

import type { InstructionFile, Workspace } from "../../../contracts";
import { SettingsGroup, SUMMARY_CARD_SURFACE, SummaryCard } from "./settings-ui";
import { MemoryDefaultsRows } from "./MemoryDefaultsRows";
import { useInstructionFiles } from "./useInstructionFiles";
import { useProjectMemory } from "./useProjectMemory";
import { timeAgo, useNow } from "./WorkspacePermissions";
import { GlobalDefaultsLink } from "./settings-scope";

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
 * prompt, each from this workspace or inherited from Global Defaults.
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
			<SettingsGroup
				title="Memory"
				data-qa-id="workspace-memory"
				actions={
					<Button
						type="button"
						variant="outline"
						size="sm"
						disabled={!enabled || memory.busy}
						onClick={() => setEditing({})}
					>
						<PlusIcon data-icon="inline-start" aria-hidden />
						New memory
					</Button>
				}
			>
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
					{memory.memory ? (
						<li>
							<SummaryCard.Row>
								<SummaryCard.Content>
									<SummaryCard.Description className="line-clamp-none">
										Kept on this computer, outside the repo, so git never shares it. Turning memory
										off keeps the notes.
									</SummaryCard.Description>
								</SummaryCard.Content>
								{memory.reveal ? (
									<SummaryCard.Actions>
										<Button type="button" variant="ghost" size="sm" onClick={memory.reveal}>
											Show in folder
										</Button>
									</SummaryCard.Actions>
								) : null}
							</SummaryCard.Row>
						</li>
					) : null}
					{enabled && notes.length === 0 ? (
						<li className="text-muted-foreground px-4 py-3 text-sm">
							No notes yet. Agents add them as they learn about the project, or add one here.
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
				{memory.error ? <FieldError>{memory.error}</FieldError> : null}
			</SettingsGroup>
			<SettingsGroup title="Instructions">
				<SummaryCard.Group>
					<MemoryDefaultsRows scope={scope} />
				</SummaryCard.Group>
			</SettingsGroup>
			<SettingsGroup
				title="Instruction files"
				description={
					<span className="flex items-center gap-1">
						This workspace's files load first, then Global Defaults' files.
						<GlobalDefaultsLink page="memory" label="Open instructions in Global Defaults" />
					</span>
				}
				actions={
					instructions.canAdd ? (
						<Button
							type="button"
							variant="outline"
							size="sm"
							onClick={() => void instructions.addFiles()}
						>
							<PlusIcon data-icon="inline-start" aria-hidden />
							Add file
						</Button>
					) : null
				}
			>
				{instructions.files === null ? null : instructions.files.length === 0 ? (
					<p className={cn(SUMMARY_CARD_SURFACE, "text-muted-foreground px-4 py-3 text-sm")}>
						No instruction files yet. Add an AGENTS.md to the primary folder, or add a file here.
					</p>
				) : (
					<ul className={SUMMARY_CARD_SURFACE}>
						{instructions.files.map((file) => (
							<InstructionFileRow
								key={`${file.scope}:${file.entry}`}
								file={file}
								onRemove={() => instructions.removeFile(file.entry)}
							/>
						))}
					</ul>
				)}
				{instructions.error ? <FieldError>{instructions.error}</FieldError> : null}
			</SettingsGroup>
			{editing ? (
				<MemoryNoteDialog
					{...(editing.note ? { note: editing.note } : {})}
					onSave={async (text, group) => {
						if (await memory.save(text, group, editing.note?.key)) setEditing(null);
					}}
					onClose={() => setEditing(null)}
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
	busy,
	onSave,
	onClose,
}: {
	note?: MemoryNote;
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
						<DialogDescription>One fact agents should know about this project.</DialogDescription>
					</DialogHeader>
					<Textarea
						aria-label="Memory"
						autoFocus
						value={text}
						onChange={(event) => setText(event.target.value)}
						className="min-h-24"
						placeholder="Tests boot real kernels with createTestKernelPair"
					/>
					<Select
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
			className="flex h-11 items-center gap-2 pr-3 pl-4"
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
