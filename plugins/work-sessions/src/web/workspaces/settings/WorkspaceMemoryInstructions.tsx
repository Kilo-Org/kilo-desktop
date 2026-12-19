import { BookOpenIcon, PlusIcon, XIcon } from "lucide-react";

import { Button } from "@kilo-desktop/ui/components/button";
import { FieldError } from "@kilo-desktop/ui/components/field";
import { SettingsPageHeader } from "@kilo-desktop/ui/components/settings-page-header";
import { cn } from "@kilo-desktop/ui/lib/utils";

import type { InstructionFile, Workspace } from "../../../contracts";
import { SettingsGroup, SUMMARY_CARD_SURFACE, SummaryCard } from "./settings-ui";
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
			<SettingsGroup title="Memory">
				<SummaryCard.Group>
					<SummaryCard.Row>
						<SummaryCard.Icon>
							<BookOpenIcon aria-hidden />
						</SummaryCard.Icon>
						<SummaryCard.Content>
							<SummaryCard.Title>Coming soon</SummaryCard.Title>
							<SummaryCard.Description className="line-clamp-none">
								Notes agents keep about this project. Until then, put lasting notes in an
								instruction file.
							</SummaryCard.Description>
						</SummaryCard.Content>
					</SummaryCard.Row>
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
