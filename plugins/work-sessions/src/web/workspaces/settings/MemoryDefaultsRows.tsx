import { RotateCcwIcon } from "lucide-react";
import { useId, useState, type ReactNode } from "react";

import { useDomainObjectState } from "@kilo-desktop/kernel/web";
import { Models, type ModelsState } from "@kilo-desktop/plugin-core/contracts";
import { Button } from "@kilo-desktop/ui/components/button";
import { FieldError } from "@kilo-desktop/ui/components/field";
import { Textarea } from "@kilo-desktop/ui/components/textarea";

import { GlobalSettingsLink, useModelPicker, type SettingsScope } from "./settings-scope";
import { SummaryCard } from "./settings-ui";
import { useMemorySettings } from "./useMemorySettings";
import { OriginLabel, type Origin } from "./WorkspaceModels";

const selectModelNames = (state: ModelsState) => state.models;

/**
 * Workspace rows link to global settings; global rows show which workspaces
 * override them. Reset removes this scope's value from kilo.json.
 */
export function MemoryDefaultsRows({
	scope,
	badge,
	between,
}: {
	scope: SettingsScope;
	badge?: (setting: "memoryModel" | "commitPrompt") => ReactNode;
	/** Rows shown between the memory model and the commit message prompt (instruction files). */
	between?: ReactNode;
}) {
	const { settings, error, save } = useMemorySettings(scope);
	const renderPicker = useModelPicker();
	const names = useDomainObjectState(Models, selectModelNames);
	const nameOf = (id: string) => names?.[id]?.name ?? id;
	if (!settings) return null;
	const isWorkspace = scope.kind === "workspace";
	const origin = (own: string | null, inherited: string | null): Origin =>
		own === null ? "inherited" : inherited === null ? "workspace-only" : "overridden";
	const source = (
		own: string | null,
		inherited: string | null,
		kiloDefault: string,
		show: (value: string) => string,
	) => {
		if (!isWorkspace) return null;
		const where = inherited ? `Global: ${show(inherited)}` : `Global: ${kiloDefault}`;
		const kind = origin(own, inherited);
		return (
			<span className="flex min-w-0 items-center gap-1.5 text-xs">
				{kind === "inherited" ? (
					<OriginLabel origin="inherited">{where}</OriginLabel>
				) : (
					<>
						<OriginLabel origin={kind} />
						<span className="text-muted-foreground truncate">
							· {inherited ? where : "Global: not set"}
						</span>
					</>
				)}
				<GlobalSettingsLink page="memory" label="Open Global Memory & Instructions" />
			</span>
		);
	};
	const reset = (label: string, onReset: () => void) => (
		<Button type="button" variant="ghost" size="sm" aria-label={`Reset ${label}`} onClick={onReset}>
			<RotateCcwIcon data-icon="inline-start" aria-hidden />
			Reset
		</Button>
	);
	const { own, inherited } = settings;
	return (
		<>
			<SummaryCard.Row role="group" aria-label="Memory model">
				<SummaryCard.Content>
					<SummaryCard.Title>Memory model</SummaryCard.Title>
					{source(own.memoryModel, inherited.memoryModel, "the session's model", nameOf) ?? (
						<SummaryCard.Description>
							Saves memory notes. Left unset, the session's model does
						</SummaryCard.Description>
					)}
				</SummaryCard.Content>
				<SummaryCard.Actions className="gap-3">
					{own.memoryModel ? reset("Memory model", () => void save({ memoryModel: null })) : null}
					<div className="w-56">
						{renderPicker ? (
							renderPicker({
								"aria-label": "Memory model",
								value: own.memoryModel ?? inherited.memoryModel,
								onChange: (memoryModel) => void save({ memoryModel }),
							})
						) : (
							<span className="text-sm">
								{own.memoryModel ? nameOf(own.memoryModel) : "Session model"}
							</span>
						)}
					</div>
					{badge ? <span className="flex w-32 justify-end">{badge("memoryModel")}</span> : null}
				</SummaryCard.Actions>
			</SummaryCard.Row>
			{between}
			<CommitPromptRow
				value={own.commitPrompt}
				placeholder={inherited.commitPrompt ?? "Kilo's own: Conventional Commits"}
				source={source(own.commitPrompt, inherited.commitPrompt, "Kilo's own", () => "custom")}
				onSave={(commitPrompt) => void save({ commitPrompt })}
				reset={
					own.commitPrompt
						? reset("Commit message prompt", () => void save({ commitPrompt: null }))
						: null
				}
				badge={badge?.("commitPrompt")}
			/>
			{error ? <FieldError className="px-4 py-2">{error}</FieldError> : null}
		</>
	);
}

function CommitPromptRow({
	value,
	placeholder,
	source,
	onSave,
	reset,
	badge,
}: {
	value: string | null;
	placeholder: string;
	source: ReactNode;
	onSave(prompt: string | null): void;
	reset: ReactNode;
	badge: ReactNode;
}) {
	const promptId = useId();
	const [draft, setDraft] = useState(value ?? "");
	const [saved, setSaved] = useState(value);
	if (saved !== value) {
		setSaved(value);
		setDraft(value ?? "");
	}
	return (
		<SummaryCard.Row role="group" aria-label="Commit message prompt" className="flex-wrap">
			<SummaryCard.Content>
				<SummaryCard.Title>
					<label htmlFor={promptId}>Commit message prompt</label>
				</SummaryCard.Title>
				{source ?? (
					<SummaryCard.Description className="line-clamp-none">
						Replaces Kilo's instructions for writing commit messages
					</SummaryCard.Description>
				)}
			</SummaryCard.Content>
			{reset || badge ? (
				<SummaryCard.Actions className="gap-3">
					{reset}
					{badge}
				</SummaryCard.Actions>
			) : null}
			<Textarea
				id={promptId}
				value={draft}
				placeholder={placeholder}
				onChange={(event) => setDraft(event.target.value)}
				onBlur={() => {
					const next = draft.trim() || null;
					if (next !== value) onSave(next);
				}}
				className="min-h-20 w-full text-xs"
			/>
		</SummaryCard.Row>
	);
}
