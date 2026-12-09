import {
	FilePlusIcon,
	FileTextIcon,
	PencilIcon,
	ScrollTextIcon,
	TriangleAlertIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useState, type FC } from "react";

import { useDomainObject } from "@kilo-desktop/kernel/web";
import { Navigation } from "@kilo-desktop/plugin-shell/contracts";
import { FileEntity, Panes } from "@kilo-desktop/plugin-work-sessions/contracts";
import { Button } from "@kilo-desktop/ui/components/button";
import {
	PopoverContent,
	PopoverDescription,
	PopoverHeader,
	PopoverTitle,
} from "@kilo-desktop/ui/components/popover";
import { toast } from "@kilo-desktop/ui/components/sonner";

import type {
	ComposerActionImplementation,
	ComposerActionPopoverProps,
	ComposerActionStateProps,
	ComposerActionTrigger,
} from "../../contracts";
import { useOptionalChatModelSelection } from "../selection/ChatModelSelectionContext";
import { AGENTS_MD_STARTER_TEMPLATE } from "./starter-template";
import {
	rulesFolders,
	useWorkspaceRules,
	type InstructionFile,
	type WorkspaceRules,
} from "./use-workspace-rules";

const basename = (path: string) =>
	path
		.replace(/[\\/]+$/u, "")
		.split(/[\\/]/u)
		.at(-1) ?? path;

function triggerLabel(rules: WorkspaceRules) {
	if (rules.status === "pending") return "Instructions";
	if (rules.status === "unavailable") {
		return <span className="text-muted-foreground">Instructions unavailable</span>;
	}
	if (rules.status === "error") {
		return <span className="text-muted-foreground">Couldn&apos;t read instructions</span>;
	}
	const [only, ...others] = rules.loaded;
	if (!only) return <span className="text-muted-foreground">No instructions</span>;
	if (others.length === 0 && only.name === "AGENTS.md") return "AGENTS.md";
	return `${rules.loaded.length} instruction files`;
}

/** The footer button: which instruction files the chat's agent gets. */
function InstructionsTrigger({
	context,
	children,
}: ComposerActionStateProps<ComposerActionTrigger>) {
	const rules = useWorkspaceRules(rulesFolders(context));
	return children({
		icon: ScrollTextIcon,
		label: triggerLabel(rules),
		tooltip: "Instructions the agent follows in this workspace",
	});
}

/**
 * Said when the chat's model comes from a model source (the Local Model
 * Server) that sends it only the workspace's instructions, without Kilo's
 * coding instructions and tools; links to where that is changed.
 */
function LocalModelNotice() {
	const selection = useOptionalChatModelSelection();
	const navigation = useDomainObject(Navigation);
	const source = selection?.modelSource;
	const model = selection?.model;
	if (
		!source ||
		!model ||
		model.providerID !== source.providerId ||
		!source.withoutCodingContext?.includes(model.modelID)
	) {
		return null;
	}
	const section = source.settingsSection;
	return (
		<div
			role="note"
			data-qa-id="kilo-instructions-local-notice"
			className="bg-warning/10 text-foreground flex items-start gap-2 rounded-md p-2 text-xs"
		>
			<TriangleAlertIcon className="text-warning mt-0.5 size-3.5 shrink-0" aria-hidden />
			<div className="flex min-w-0 flex-col items-start gap-1">
				<span>
					{source.title} gives this model these instructions only, without Kilo&apos;s coding
					instructions and tools.
				</span>
				{navigation ? (
					<Button
						type="button"
						variant="link"
						size="xs"
						className="h-auto p-0"
						data-qa-id="kilo-instructions-local-settings"
						onClick={() =>
							void navigation.methods
								.openSettings(section ? { section } : {})
								.catch(() => undefined)
						}
					>
						Change in model settings
					</Button>
				) : null}
			</div>
		</div>
	);
}

const FileRow: FC<{
	file: InstructionFile;
	onEdit: ((path: string) => void) | undefined;
}> = ({ file, onEdit }) => (
	<li
		data-qa-id="kilo-instructions-file"
		data-exists={file.exists}
		className="flex min-w-0 items-center gap-2"
	>
		<FileTextIcon
			className={
				file.exists
					? "text-foreground/60 size-3.5 shrink-0"
					: "text-foreground/30 size-3.5 shrink-0"
			}
			aria-hidden
		/>
		<div className="flex min-w-0 flex-1 flex-col">
			<span className="truncate text-xs font-medium" title={file.path}>
				{file.relativePath}
			</span>
			<span className="text-muted-foreground truncate text-xs">
				{file.folder.isPrimary
					? "Primary folder"
					: `Additional folder · ${basename(file.folder.path)}`}
				{file.exists ? "" : " · Not created"}
			</span>
		</div>
		{file.exists && onEdit ? (
			<Button
				type="button"
				variant="ghost"
				size="icon-xs"
				aria-label={`Edit ${file.relativePath}`}
				data-qa-id="kilo-instructions-edit"
				onClick={() => onEdit(file.path)}
			>
				<PencilIcon aria-hidden />
			</Button>
		) : null}
	</li>
);

/**
 * The instruction files Kilo gives the chat's agent: the primary folder's
 * (where the chat works) and the additional folders' (added to the system
 * prompt by kilo.chat), each opened for editing in the Files pane; Create
 * writes a starter AGENTS.md in the primary folder. Read again each time it
 * opens, so a file edited elsewhere shows.
 */
function InstructionsContent(props: ComposerActionPopoverProps) {
	const { open, close, workSessionId } = props;
	const rules = useWorkspaceRules(rulesFolders(props));
	const panes = useDomainObject(Panes);
	const [creating, setCreating] = useState(false);
	const refetch = useEffectEvent(rules.refetch);
	useEffect(() => {
		if (open) refetch();
	}, [open]);

	const openFile =
		panes && workSessionId
			? (path: string) => {
					close();
					void panes.methods
						.openObject({ workSessionId, ref: { type: FileEntity.id, id: path } })
						.then((pane) => {
							if (!pane) toast.error("No pane can open this file.", { description: path });
						})
						.catch(() => toast.error("Couldn't open the file.", { description: path }));
				}
			: undefined;

	const { createPrimary, missingPrimaryTarget } = rules;
	const create = createPrimary
		? () => {
				setCreating(true);
				void createPrimary(AGENTS_MD_STARTER_TEMPLATE)
					.then((path) => openFile?.(path))
					.catch((error: unknown) => {
						toast.error("Couldn't create AGENTS.md", {
							description: error instanceof Error ? error.message : undefined,
						});
					})
					.finally(() => setCreating(false));
			}
		: undefined;

	return (
		<PopoverContent
			align="start"
			side="top"
			className="w-80"
			data-qa-id="kilo-instructions-popover"
		>
			<PopoverHeader>
				<PopoverTitle>Instructions</PopoverTitle>
				<PopoverDescription className="text-xs">
					The agent follows these files in every turn.
				</PopoverDescription>
			</PopoverHeader>
			<LocalModelNotice />
			{rules.status === "unavailable" ? (
				<p className="text-muted-foreground text-xs" data-qa-id="kilo-instructions-unavailable">
					This version of Kilo can&apos;t list instruction files.
				</p>
			) : rules.status === "error" ? (
				<div className="flex flex-col items-start gap-2">
					<p className="text-muted-foreground text-xs" data-qa-id="kilo-instructions-error">
						Couldn&apos;t read instruction files.
					</p>
					<Button
						type="button"
						variant="outline"
						size="sm"
						data-qa-id="kilo-instructions-retry"
						onClick={() => rules.refetch()}
					>
						Try again
					</Button>
				</div>
			) : (
				<ul className="flex flex-col gap-2" data-qa-id="kilo-instructions-files">
					{rules.files.map((file) => (
						<FileRow key={file.path} file={file} onEdit={openFile} />
					))}
				</ul>
			)}
			{missingPrimaryTarget && create ? (
				<Button
					type="button"
					variant="outline"
					size="sm"
					disabled={creating}
					data-qa-id="kilo-instructions-create"
					onClick={create}
				>
					<FilePlusIcon aria-hidden />
					Create AGENTS.md
				</Button>
			) : null}
			<p className="text-muted-foreground text-xs">Your global instructions are loaded too.</p>
		</PopoverContent>
	);
}

/** kilo.chat's `instructions` composer action, in the footer under a chat's composer. */
export const instructionsAction: ComposerActionImplementation = {
	kind: "popover",
	Trigger: InstructionsTrigger,
	Content: InstructionsContent,
};
