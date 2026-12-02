import { ChevronDownIcon } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { useDomainObject } from "@kilo-desktop/kernel/web";
import { Button } from "@kilo-desktop/ui/components/button";
import { ButtonGroup } from "@kilo-desktop/ui/components/button-group";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuGroup,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@kilo-desktop/ui/components/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@kilo-desktop/ui/components/tooltip";
import {
	fileManagerName,
	revealInFileManagerLabel,
} from "@kilo-desktop/ui/lib/reveal-in-file-manager";

import { Documents } from "../../contracts/index.js";
import { EXTERNAL_EDITORS, type ExternalEditorId } from "../../contracts/models.js";
import { documentsUnavailable } from "../documents.js";
import { EXTERNAL_EDITOR_ICONS, FileManagerIcon } from "./ExternalEditorIcons.js";

const PREFERRED_EXTERNAL_EDITOR_STORAGE_KEY = "files.preferredExternalEditor";
const FILE_MANAGER_TARGET = "file-manager" as const;

export type ExternalOpenTarget = ExternalEditorId | typeof FILE_MANAGER_TARGET;

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : "The file operation failed.";
}

function preferredExternalTarget(
	availableEditors: readonly ExternalEditorId[],
	canReveal: boolean,
): ExternalOpenTarget | null {
	try {
		const stored = localStorage.getItem(PREFERRED_EXTERNAL_EDITOR_STORAGE_KEY);
		if (stored === FILE_MANAGER_TARGET && canReveal) return FILE_MANAGER_TARGET;
		const storedEditor = EXTERNAL_EDITORS.find(({ id }) => id === stored)?.id;
		if (storedEditor && availableEditors.includes(storedEditor)) return storedEditor;
	} catch {
		// An unavailable storage backend should not prevent launching an editor.
	}
	return (
		EXTERNAL_EDITORS.find(({ id }) => availableEditors.includes(id))?.id ??
		(canReveal ? FILE_MANAGER_TARGET : null)
	);
}

export interface ExternalEditorActionsModel {
	readonly availableEditors: readonly ExternalEditorId[] | null;
	readonly preferredTarget: ExternalOpenTarget | null;
	readonly canReveal: boolean;
	readonly error: string | null;
	open(target: ExternalOpenTarget): Promise<void>;
}

export function useExternalEditorActions({
	workspaceDirectory,
	relativePath,
}: {
	readonly workspaceDirectory?: string;
	readonly relativePath?: string | null;
}): ExternalEditorActionsModel {
	const documents = useDomainObject(Documents);
	const [actionError, setActionError] = useState<string | null>(null);
	const [preferredTargetOverride, setPreferredTargetOverride] = useState<ExternalOpenTarget | null>(
		null,
	);
	const editorsQuery = useQuery({
		queryKey: ["kilo.files", "external-editors"],
		queryFn: () => documents?.methods.listExternalEditors(undefined) ?? documentsUnavailable(),
		enabled: documents !== null,
		staleTime: Number.POSITIVE_INFINITY,
		gcTime: 5 * 60_000,
	});
	const availableEditors = editorsQuery.data?.editors ?? null;
	const canReveal = Boolean(documents && workspaceDirectory && relativePath);
	const preferredTarget =
		preferredTargetOverride ??
		(availableEditors !== null
			? preferredExternalTarget(availableEditors, canReveal)
			: canReveal
				? FILE_MANAGER_TARGET
				: null);
	const error = actionError ?? (editorsQuery.error ? errorMessage(editorsQuery.error) : null);

	const open = async (target: ExternalOpenTarget) => {
		if (!workspaceDirectory || !relativePath) return;
		setActionError(null);
		try {
			if (!documents) documentsUnavailable();
			if (target === FILE_MANAGER_TARGET) {
				await documents.methods.revealInFileManager({ workspaceDirectory, relativePath });
			} else {
				await documents.methods.openExternalEditor({
					workspaceDirectory,
					relativePath,
					editor: target,
				});
			}
			try {
				localStorage.setItem(PREFERRED_EXTERNAL_EDITOR_STORAGE_KEY, target);
			} catch {
				// Launch success does not depend on remembering the preference.
			}
			setPreferredTargetOverride(target);
		} catch (launchError) {
			setActionError(errorMessage(launchError));
		}
	};

	return { availableEditors, preferredTarget, canReveal, error, open };
}

export function ExternalEditorActions({
	model: { availableEditors, preferredTarget, canReveal, open },
}: {
	readonly model: ExternalEditorActionsModel;
}) {
	const PreferredIcon =
		preferredTarget === FILE_MANAGER_TARGET
			? FileManagerIcon
			: preferredTarget
				? EXTERNAL_EDITOR_ICONS[preferredTarget]
				: null;
	const openLabel =
		preferredTarget === FILE_MANAGER_TARGET
			? revealInFileManagerLabel()
			: preferredTarget
				? `Open file in ${EXTERNAL_EDITORS.find(({ id }) => id === preferredTarget)?.label ?? "preferred editor"}`
				: "Open file in preferred editor";
	const installedEditors = new Set(availableEditors);

	return (
		<ButtonGroup aria-label="Open in external editor">
			<Tooltip disableHoverablePopup>
				<TooltipTrigger
					render={
						<Button
							aria-label={openLabel}
							data-qa-id="files-open-external-editor"
							disabled={!preferredTarget}
							onClick={() => {
								if (preferredTarget) void open(preferredTarget);
							}}
							size="sm"
							variant="outline"
						/>
					}
				>
					{PreferredIcon ? (
						<PreferredIcon
							aria-hidden="true"
							data-editor-icon={preferredTarget ?? undefined}
							data-icon="inline-start"
						/>
					) : null}
					<span className="sr-only">Open</span>
				</TooltipTrigger>
				<TooltipContent side="bottom">{openLabel}</TooltipContent>
			</Tooltip>
			<DropdownMenu>
				<DropdownMenuTrigger
					render={
						<Button
							aria-label="Choose external editor"
							data-qa-id="files-external-editor-menu"
							disabled={availableEditors === null && !canReveal}
							size="icon-sm"
							variant="outline"
						/>
					}
				>
					<ChevronDownIcon aria-hidden="true" />
				</DropdownMenuTrigger>
				<DropdownMenuContent align="end">
					<DropdownMenuGroup>
						{availableEditors?.length === 0 && !canReveal ? (
							<DropdownMenuItem disabled>No installed editors found</DropdownMenuItem>
						) : null}
						{EXTERNAL_EDITORS.filter(({ id }) => installedEditors.has(id)).map(({ id, label }) => {
							const EditorIcon = EXTERNAL_EDITOR_ICONS[id];
							return (
								<DropdownMenuItem
									key={id}
									data-qa-id={`files-external-editor-${id}`}
									onClick={() => void open(id)}
								>
									<EditorIcon aria-hidden="true" data-editor-icon={id} />
									{label}
								</DropdownMenuItem>
							);
						})}
						{canReveal ? (
							<DropdownMenuItem
								data-qa-id="files-reveal-in-file-manager"
								onClick={() => void open(FILE_MANAGER_TARGET)}
							>
								<FileManagerIcon aria-hidden="true" data-editor-icon={FILE_MANAGER_TARGET} />
								{fileManagerName()}
							</DropdownMenuItem>
						) : null}
					</DropdownMenuGroup>
				</DropdownMenuContent>
			</DropdownMenu>
		</ButtonGroup>
	);
}
