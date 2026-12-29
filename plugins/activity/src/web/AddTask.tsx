import { PaperclipIcon, PlusIcon } from "lucide-react";
import {
	type ChangeEvent,
	type ClipboardEvent,
	type DragEvent,
	type FormEvent,
	type KeyboardEvent,
	useRef,
	useState,
} from "react";

import { useDomainObject, useDomainObjectState } from "@kilo-desktop/kernel/web";
import { Workspaces } from "@kilo-desktop/plugin-work-sessions/contracts";
import { Button } from "@kilo-desktop/ui/components/button";
import { Input } from "@kilo-desktop/ui/components/input";
import { Textarea } from "@kilo-desktop/ui/components/textarea";

import { type AttachmentFile, MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS, Tasks } from "../contracts";
import { PickedFiles } from "./Attachments";
import { reasonOf } from "./report-failure";
import { WorkspaceLabel, WorkspaceMenu } from "./WorkspaceMenu";

function readFile(file: File): Promise<AttachmentFile> {
	return new Promise((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => {
			const data = String(reader.result).split(",", 2)[1] ?? "";
			resolve({ name: file.name, mime: file.type || "application/octet-stream", data });
		};
		reader.onerror = () => reject(new Error(`Could not read ${file.name}.`));
		reader.readAsDataURL(file);
	});
}

const bare =
	"border-transparent bg-transparent px-0 shadow-none focus-visible:border-transparent focus-visible:ring-0 dark:bg-transparent";

function TaskEditor({ onClose }: { readonly onClose: () => void }) {
	const tasks = useDomainObject(Tasks);
	const workspaces = useDomainObjectState(Workspaces, (state) => state.workspaces) ?? [];
	const activeId = useDomainObjectState(Workspaces, (state) => state.activeId) ?? null;
	const [title, setTitle] = useState("");
	const [note, setNote] = useState("");
	const [files, setFiles] = useState<readonly File[]>([]);
	const [chosen, setChosen] = useState<string | null>();
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState<string>();
	const titleRef = useRef<HTMLInputElement>(null);
	const pickerRef = useRef<HTMLInputElement>(null);
	const workspace = workspaces.find(({ id }) => id === (chosen === undefined ? activeId : chosen));

	function attach(added: readonly File[]) {
		const [tooLarge] = added.filter(({ size }) => size > MAX_ATTACHMENT_BYTES);
		const next = [...files, ...added.filter(({ size }) => size <= MAX_ATTACHMENT_BYTES)];
		setFiles(next.slice(0, MAX_ATTACHMENTS));
		if (tooLarge) setError(`${tooLarge.name} is larger than 20 MB.`);
		else if (next.length > MAX_ATTACHMENTS)
			setError(`A task can have up to ${MAX_ATTACHMENTS} attachments.`);
		else setError(undefined);
	}
	async function save() {
		if (!tasks || !title.trim() || saving) return;
		setSaving(true);
		setError(undefined);
		try {
			await tasks.methods.addTask({
				title,
				note,
				workspaceId: workspace?.id ?? null,
				attachments: await Promise.all(files.map(readFile)),
			});
			setTitle("");
			setNote("");
			setFiles([]);
			titleRef.current?.focus();
		} catch (reason) {
			setError(reasonOf(reason, "Could not add the task. Try again."));
		}
		setSaving(false);
	}
	const onSubmit = (event: FormEvent) => {
		event.preventDefault();
		void save();
	};
	const onKeyDown = (event: KeyboardEvent<HTMLFormElement>) => {
		if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
			event.preventDefault();
			event.currentTarget.requestSubmit();
		}
		// With something typed, only Cancel discards it.
		if (event.key === "Escape" && !title && !note && !files.length) onClose();
	};
	const onPaste = (event: ClipboardEvent) => {
		const pasted = [...event.clipboardData.files];
		if (!pasted.length) return;
		event.preventDefault();
		attach(pasted);
	};
	const onDrop = (event: DragEvent) => {
		event.preventDefault();
		attach([...event.dataTransfer.files]);
	};
	const onDragOver = (event: DragEvent) => {
		if (event.dataTransfer.types.includes("Files")) event.preventDefault();
	};
	const onPick = (event: ChangeEvent<HTMLInputElement>) => {
		attach([...(event.target.files ?? [])]);
		event.target.value = "";
	};
	return (
		<form
			aria-label="New task"
			data-qa-id="activity-task-editor"
			className="bg-card -mx-3 flex flex-col gap-2 rounded-xl border p-3"
			onSubmit={onSubmit}
			onKeyDown={onKeyDown}
			onPaste={onPaste}
			onDrop={onDrop}
			onDragOver={onDragOver}
		>
			<Input
				ref={titleRef}
				autoFocus
				aria-label="Title"
				placeholder="What needs doing?"
				maxLength={500}
				value={title}
				className={`${bare} h-7 font-medium`}
				data-qa-id="activity-task-title"
				onChange={(event) => setTitle(event.target.value)}
			/>
			<Textarea
				aria-label="Notes"
				placeholder="Notes"
				maxLength={10_000}
				value={note}
				className={`${bare} max-h-60 min-h-10 resize-none py-0`}
				data-qa-id="activity-task-note"
				onChange={(event) => setNote(event.target.value)}
			/>
			{files.length > 0 && (
				<PickedFiles
					files={files}
					onRemove={(removed) => setFiles(files.filter((file) => file !== removed))}
				/>
			)}
			{error && (
				<p role="alert" className="text-destructive text-xs">
					{error}
				</p>
			)}
			<div className="flex flex-wrap items-center gap-1">
				<input
					ref={pickerRef}
					type="file"
					multiple
					hidden
					data-qa-id="activity-task-files"
					onChange={onPick}
				/>
				<Button size="sm" variant="ghost" onClick={() => pickerRef.current?.click()}>
					<PaperclipIcon data-icon="inline-start" aria-hidden /> Attach
				</Button>
				{workspaces.length > 0 && (
					<WorkspaceMenu
						align="start"
						workspaces={workspaces}
						selected={workspace?.id ?? null}
						onSelect={setChosen}
						trigger={
							<Button
								size="sm"
								variant="ghost"
								className="max-w-48"
								aria-label={`Workspace: ${workspace?.name ?? "none"}`}
								data-qa-id="activity-task-workspace"
							/>
						}
					>
						<WorkspaceLabel workspace={workspace} />
					</WorkspaceMenu>
				)}
				<div className="ml-auto flex gap-1">
					<Button size="sm" variant="ghost" onClick={onClose}>
						Cancel
					</Button>
					<Button
						size="sm"
						type="submit"
						disabled={!title.trim() || saving}
						data-qa-id="activity-task-save"
					>
						Add task
					</Button>
				</div>
			</div>
		</form>
	);
}

/** The first line of To-do: opens in place to write a task, and stays open for the next one. */
export function AddTask() {
	const [open, setOpen] = useState(false);
	if (open) return <TaskEditor onClose={() => setOpen(false)} />;
	return (
		<button
			type="button"
			data-qa-id="activity-add-task"
			className="text-muted-foreground hover:bg-state-hover hover:text-foreground focus-visible:ring-ring/50 -mx-3 flex items-center gap-3 rounded-xl p-3 text-left outline-none focus-visible:ring-3"
			onClick={() => setOpen(true)}
		>
			<span
				data-slot="add-mark"
				className="flex size-5 shrink-0 items-center justify-center rounded-full border border-dashed"
			>
				<PlusIcon aria-hidden className="size-3" />
			</span>
			Add a task
		</button>
	);
}
