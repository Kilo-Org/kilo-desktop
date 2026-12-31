import { ChevronDownIcon, PlayIcon, PlusIcon } from "lucide-react";
import {
	type ChangeEvent,
	type ClipboardEvent,
	type DragEvent,
	type FormEvent,
	type KeyboardEvent,
	type ReactElement,
	type ReactNode,
	useRef,
	useState,
} from "react";

import { formatChord } from "@kilo-desktop/kernel";
import { useDomainObject, useDomainObjectState, useKernel } from "@kilo-desktop/kernel/web";
import { Workspaces } from "@kilo-desktop/plugin-work-sessions/contracts";
import { Button } from "@kilo-desktop/ui/components/button";
import { Kbd } from "@kilo-desktop/ui/components/kbd";
import { Textarea } from "@kilo-desktop/ui/components/textarea";
import { Tooltip, TooltipContent, TooltipTrigger } from "@kilo-desktop/ui/components/tooltip";

import {
	type AttachmentFile,
	MAX_ATTACHMENT_BYTES,
	MAX_ATTACHMENTS,
	MAX_NOTE,
	MAX_TITLE,
	Tasks,
} from "../contracts";
import { PickedFiles } from "./Attachments";
import { reasonOf } from "./report-failure";
import type { TaskStarts } from "./task-starts";
import { WorkspaceLabel, WorkspaceMenu } from "./WorkspaceMenu";

/** A task being written. */
export interface TaskDraft {
	readonly text: string;
	readonly files: readonly File[];
	/** The workspace picked for it; the active one until then. */
	readonly workspaceId?: string | null;
}
export const EMPTY_DRAFT: TaskDraft = { text: "", files: [] };

/** The first line is the title and the rest its notes. A first line too long for one is kept whole in the notes. */
function wordsOf(text: string): { title: string; note: string } {
	const whole = text.trim();
	const [first = "", ...rest] = whole.split("\n");
	const title = first.trim();
	if (title.length > MAX_TITLE) return { title: `${title.slice(0, MAX_TITLE - 1)}…`, note: whole };
	return { title, note: rest.join("\n").trim() };
}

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

/** What a button does, and the Enter key that does it too. */
function EnterHint({
	modified = false,
	children,
	trigger,
}: {
	/** Pressed with ⌘, or Ctrl elsewhere. */
	readonly modified?: boolean;
	readonly children: ReactNode;
	readonly trigger: ReactElement;
}) {
	const { platform } = useKernel().keyboard;
	const isMac = platform === "mac";
	const keys = formatChord(
		{ code: "Enter", alt: false, shift: false, meta: modified && isMac, ctrl: modified && !isMac },
		platform,
	);
	return (
		<Tooltip>
			<TooltipTrigger render={trigger} />
			<TooltipContent side="bottom">
				{children} <Kbd>{keys.join(isMac ? "" : "+")}</Kbd>
			</TooltipContent>
		</Tooltip>
	);
}

/**
 * Writes a task, to keep for later or to start at once. It looks like the New Session page's
 * composer, whose component belongs to kilo.chat. Enter only adds the task: starting it sends it to
 * Kilo, so that takes ⌘/Ctrl+Enter, as in a task's details.
 */
export function AddTask({
	draft,
	onDraft,
	startTask,
}: {
	readonly draft: TaskDraft;
	readonly onDraft: (change: (draft: TaskDraft) => TaskDraft) => void;
	readonly startTask: TaskStarts["start"];
}) {
	const { text, files } = draft;
	const tasks = useDomainObject(Tasks);
	const workspaces = useDomainObjectState(Workspaces, (state) => state.workspaces) ?? [];
	const activeId = useDomainObjectState(Workspaces, (state) => state.activeId) ?? null;
	const [saving, setSaving] = useState(false);
	const [dragging, setDragging] = useState(false);
	const [error, setError] = useState<string>();
	const inputRef = useRef<HTMLTextAreaElement>(null);
	const pickerRef = useRef<HTMLInputElement>(null);
	const chosen = draft.workspaceId === undefined ? activeId : draft.workspaceId;
	const workspace = workspaces.find(({ id }) => id === chosen);
	const words = wordsOf(text);
	const unready = !words.title || saving;

	function attach(added: readonly File[]) {
		const [tooLarge] = added.filter(({ size }) => size > MAX_ATTACHMENT_BYTES);
		const next = [...files, ...added.filter(({ size }) => size <= MAX_ATTACHMENT_BYTES)];
		onDraft((current) => ({ ...current, files: next.slice(0, MAX_ATTACHMENTS) }));
		if (tooLarge) setError(`${tooLarge.name} is larger than 20 MB.`);
		else if (next.length > MAX_ATTACHMENTS)
			setError(`A task can have up to ${MAX_ATTACHMENTS} attachments.`);
		else setError(undefined);
	}
	/** A started task is added first, so it isn't lost if it can't start. */
	async function save(start?: NonNullable<TaskStarts["start"]>) {
		if (!tasks || unready) return;
		setSaving(true);
		setError(undefined);
		try {
			const workspaceId = workspace?.id ?? null;
			const attachments = await Promise.all(files.map(readFile));
			const { id } = await tasks.methods.addTask({ ...words, workspaceId, attachments });
			onDraft((current) => ({ ...current, text: "", files: [] }));
			inputRef.current?.focus();
			start?.({
				id,
				words: { ...words, manual: true, action: "", why: "", evidence: [] },
				workspaceId,
				files: () => Promise.resolve(attachments),
			});
		} catch (reason) {
			setError(reasonOf(reason, "Could not add the task. Try again."));
		}
		setSaving(false);
	}
	const onSubmit = (event: FormEvent) => {
		event.preventDefault();
		void save();
	};
	const onKeyDown = (event: KeyboardEvent) => {
		if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
		event.preventDefault();
		void save((event.metaKey || event.ctrlKey) && startTask ? startTask : undefined);
	};
	const onPaste = (event: ClipboardEvent) => {
		const pasted = [...event.clipboardData.files];
		if (!pasted.length) return;
		event.preventDefault();
		attach(pasted);
	};
	const onDrop = (event: DragEvent) => {
		event.preventDefault();
		setDragging(false);
		attach([...event.dataTransfer.files]);
	};
	const onDragOver = (event: DragEvent) => {
		if (!event.dataTransfer.types.includes("Files")) return;
		event.preventDefault();
		setDragging(true);
	};
	const onDragLeave = (event: DragEvent<HTMLFormElement>) => {
		if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
	};
	const onPick = (event: ChangeEvent<HTMLInputElement>) => {
		attach([...(event.target.files ?? [])]);
		event.target.value = "";
	};
	return (
		<form
			aria-label="New task"
			data-qa-id="activity-task-editor"
			data-dragging={dragging || undefined}
			className="bg-muted/60 data-dragging:border-ring data-dragging:bg-accent/50 -mx-3 flex flex-col gap-2 rounded-[1rem] border border-transparent p-2 data-dragging:border-dashed"
			onSubmit={onSubmit}
			onPaste={onPaste}
			onDrop={onDrop}
			onDragOver={onDragOver}
			onDragLeave={onDragLeave}
		>
			{files.length > 0 && (
				<PickedFiles
					files={files}
					onRemove={(removed) =>
						onDraft((current) => ({
							...current,
							files: current.files.filter((file) => file !== removed),
						}))
					}
				/>
			)}
			<Textarea
				ref={inputRef}
				aria-label="Task"
				placeholder="What needs doing?"
				maxLength={MAX_NOTE}
				value={text}
				readOnly={saving}
				className="max-h-[min(45dvh,24rem)] min-h-11 resize-none rounded-none border-0 bg-transparent px-1 pt-0 pb-1 text-sm shadow-none focus-visible:ring-0 dark:bg-transparent"
				data-qa-id="activity-task-input"
				onChange={(event) => {
					const { value } = event.target;
					onDraft((current) => ({ ...current, text: value }));
				}}
				onKeyDown={onKeyDown}
			/>
			{error && (
				<p role="alert" className="text-destructive px-1 text-xs">
					{error}
				</p>
			)}
			<div className="flex flex-wrap items-center justify-between gap-1.5">
				<div className="flex min-w-0 items-center">
					<input
						ref={pickerRef}
						type="file"
						multiple
						hidden
						data-qa-id="activity-task-files"
						onChange={onPick}
					/>
					<Tooltip>
						<TooltipTrigger
							render={<Button size="icon-sm" variant="ghost" />}
							aria-label="Attach files"
							className="me-1 rounded-full"
							onClick={() => pickerRef.current?.click()}
						>
							<PlusIcon aria-hidden className="size-4.5 stroke-[1.5px]" />
						</TooltipTrigger>
						<TooltipContent side="bottom">Attach files</TooltipContent>
					</Tooltip>
					{workspaces.length > 0 && (
						<WorkspaceMenu
							align="start"
							workspaces={workspaces}
							selected={workspace?.id ?? null}
							onSelect={(workspaceId) => onDraft((current) => ({ ...current, workspaceId }))}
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
							<ChevronDownIcon data-icon="inline-end" aria-hidden className="opacity-60" />
						</WorkspaceMenu>
					)}
				</div>
				<div className="ml-auto flex shrink-0 items-center gap-1.5">
					<EnterHint
						trigger={
							<Button
								size="sm"
								type="submit"
								variant="outline"
								className="rounded-full px-3"
								disabled={unready}
								data-qa-id="activity-task-add"
							>
								Add task
							</Button>
						}
					>
						Keep it in To-do.
					</EnterHint>
					{startTask && (
						<EnterHint
							modified
							trigger={
								<Button
									size="sm"
									className="rounded-full px-3"
									disabled={unready}
									data-qa-id="activity-task-start"
									onClick={() => void save(startTask)}
								>
									<PlayIcon data-icon="inline-start" aria-hidden />
									Start task
								</Button>
							}
						>
							Kilo works on it in the background.
						</EnterHint>
					)}
				</div>
			</div>
		</form>
	);
}
