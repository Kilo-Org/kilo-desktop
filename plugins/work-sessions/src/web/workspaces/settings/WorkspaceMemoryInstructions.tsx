import { BookOpenIcon, PlusIcon, XIcon } from "lucide-react";

import { Button } from "@kilo-desktop/ui/components/button";
import { FieldError } from "@kilo-desktop/ui/components/field";
import { SettingsPageHeader } from "@kilo-desktop/ui/components/settings-page-header";
import { cn } from "@kilo-desktop/ui/lib/utils";

import type { InstructionFile, Workspace } from "../../../contracts";
import { useInstructionFiles } from "./useInstructionFiles";
import { GlobalDefaultsLink } from "./settings-scope";

/**
 * Workspace settings → Memory & Instructions: the instruction files agents
 * read in this workspace. Memory notes are a placeholder until agents can
 * keep them.
 */
export function WorkspaceMemoryInstructions({ workspace }: { workspace: Workspace }) {
	const instructions = useInstructionFiles({ kind: "workspace", workspace });

	return (
		<div className="flex min-w-0 flex-col gap-6">
			<SettingsPageHeader
				title="Memory & Instructions"
				description="What agents read at the start of every session in this workspace."
			/>
			<section className="flex flex-col gap-4">
				<h2 className="text-sm font-medium">Memory</h2>
				<div className="bg-card flex items-center gap-2.5 rounded-lg border p-3">
					<span className="flex size-8 shrink-0 items-center justify-center rounded-md border">
						<BookOpenIcon className="text-muted-foreground size-4" aria-hidden />
					</span>
					<div className="flex min-w-0 flex-1 flex-col gap-0.5">
						<span className="text-sm font-medium">Coming soon</span>
						<span className="text-muted-foreground text-xs">
							Notes agents keep about this project. Until then, put lasting notes in an instruction
							file.
						</span>
					</div>
				</div>
			</section>
			<section className="flex flex-col gap-4">
				<h2 className="text-sm font-medium">Instructions</h2>
				<div className="bg-card overflow-hidden rounded-lg border">
					<div className="flex items-center gap-4 px-3 pt-3 pb-2">
						<div className="flex min-w-0 flex-1 flex-col">
							<span className="text-sm font-medium">Instruction files</span>
							<span className="text-muted-foreground flex items-center gap-1 text-xs leading-snug">
								This workspace's files load first, then Global Defaults' files.
								<GlobalDefaultsLink page="memory" label="Open instructions in Global Defaults" />
							</span>
						</div>
						{instructions.canAdd ? (
							<Button
								type="button"
								variant="outline"
								size="sm"
								onClick={() => void instructions.addFiles()}
							>
								<PlusIcon data-icon="inline-start" aria-hidden />
								Add file
							</Button>
						) : null}
					</div>
					<div className="px-3 pb-3">
						{instructions.files === null ? null : instructions.files.length === 0 ? (
							<p className="text-muted-foreground py-1 text-sm">
								No instruction files yet. Add an AGENTS.md to the primary folder, or add a file
								here.
							</p>
						) : (
							<ul className="flex flex-col gap-1">
								{instructions.files.map((file) => (
									<InstructionFileRow
										key={`${file.scope}:${file.entry}`}
										file={file}
										onRemove={() => instructions.removeFile(file.entry)}
									/>
								))}
							</ul>
						)}
					</div>
				</div>
				{instructions.error ? <FieldError>{instructions.error}</FieldError> : null}
			</section>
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
				"flex h-8 shrink-0 items-center gap-2 rounded-md pl-2.5",
				isGlobal ? "bg-muted pr-2.5" : "border pr-1.5",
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
