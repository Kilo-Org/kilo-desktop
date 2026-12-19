import { ChevronDownIcon, RotateCcwIcon } from "lucide-react";
import { useState, type ComponentType, type ReactNode } from "react";

import { useDomainObjectState, useExtensions } from "@kilo-desktop/kernel/web";
import { Models, type ModelsState } from "@kilo-desktop/plugin-core/contracts";
import { Button } from "@kilo-desktop/ui/components/button";
import { FieldError } from "@kilo-desktop/ui/components/field";
import { SettingsPageHeader } from "@kilo-desktop/ui/components/settings-page-header";
import { cn } from "@kilo-desktop/ui/lib/utils";

import { ModelPicker, type ModelPickerProps, type Workspace } from "../../../contracts";
import { useWorkspaceModels } from "./useWorkspaceModels";
import { GlobalDefaultsLink } from "./settings-scope";

type Origin = "inherited" | "overridden" | "workspace-only";

const ORIGIN_STYLE: Record<Origin, { label: string; text: string; dot: string }> = {
	inherited: {
		label: "Inherited",
		text: "text-muted-foreground",
		dot: "border-muted-foreground border-[1.5px]",
	},
	overridden: { label: "Overridden", text: "text-info", dot: "bg-info" },
	"workspace-only": { label: "Workspace only", text: "text-warning", dot: "bg-warning" },
};

const selectModelNames = (state: ModelsState) => state.models;
const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/**
 * Workspace settings → Models: the default and small model, each inherited
 * from the global kilo.json until the workspace overrides it. The default
 * model's effort is the default agent's. Pickers come from the
 * `model-picker` point (kilo.chat's composer picker).
 */
export function WorkspaceModels({ workspace }: { workspace: Workspace }) {
	const { models, error, save } = useWorkspaceModels({ kind: "workspace", workspace });
	const Picker = useExtensions(ModelPicker).find(
		(contribution) => contribution.implementation,
	)?.implementation;
	const names = useDomainObjectState(Models, selectModelNames);
	const nameOf = (id: string | null) => (id ? (names?.[id]?.name ?? id) : null);

	return (
		<div className="flex min-w-0 flex-col gap-6">
			<SettingsPageHeader title="Models" description="Which models agents use in this workspace." />
			<div className="bg-card flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg border px-3 py-2.5">
				<span className="text-muted-foreground flex-1 text-xs">
					Every field shows where its value comes from
				</span>
				{(Object.keys(ORIGIN_STYLE) as Origin[]).map((origin) => (
					<OriginLabel key={origin} origin={origin} />
				))}
			</div>
			{models ? (
				<div className="bg-card overflow-hidden rounded-lg border" data-qa-id="workspace-models">
					<ModelRow
						label="Default model"
						Picker={Picker}
						workspaceValue={models.workspace.model}
						globalValue={models.global.model}
						effort={{
							workspace: models.workspace.effort,
							global: models.global.effort,
							agent: models.defaultAgent,
							onChange: (effort) => void save({ effort }),
						}}
						nameOf={nameOf}
						onChange={(model) => void save({ model })}
						onReset={() => void save({ model: null, effort: null })}
					/>
					<ModelRow
						label="Small model"
						Picker={Picker}
						workspaceValue={models.workspace.smallModel}
						globalValue={models.global.smallModel}
						nameOf={nameOf}
						onChange={(smallModel) => void save({ smallModel })}
						onReset={() => void save({ smallModel: null })}
					/>
					<UpcomingRow label="Subagent model" />
					<UpcomingRow label="Reasoning effort overrides" />
				</div>
			) : null}
			{error ? <FieldError>{error}</FieldError> : null}
		</div>
	);
}

function OriginLabel({ origin, children }: { origin: Origin; children?: ReactNode }) {
	const style = ORIGIN_STYLE[origin];
	return (
		<span
			className={cn("flex shrink-0 items-center gap-1.5 text-xs whitespace-nowrap", style.text)}
		>
			<span className={cn("size-1.5 shrink-0 rounded-full", style.dot)} aria-hidden />
			{children ?? style.label}
		</span>
	);
}

function ModelRow({
	label,
	Picker,
	workspaceValue,
	globalValue,
	effort,
	nameOf,
	onChange,
	onReset,
}: {
	label: string;
	Picker: ComponentType<ModelPickerProps> | undefined;
	workspaceValue: string | null;
	globalValue: string | null;
	effort?: {
		workspace: string | null;
		global: string | null;
		agent: string;
		onChange(effort: string): void;
	};
	nameOf(id: string | null): string | null;
	onChange(model: string): void;
	onReset(): void;
}) {
	const [unlocked, setUnlocked] = useState(false);
	const overridden = workspaceValue !== null || (effort?.workspace ?? null) !== null;
	// With nothing to inherit there is nothing to override: pick straight away.
	const inheritsValue = globalValue !== null;
	const editable = overridden || unlocked || !inheritsValue;
	const origin: Origin = !overridden
		? "inherited"
		: globalValue === null
			? "workspace-only"
			: "overridden";
	const globalEffort = effort?.global ? ` · ${capitalize(effort.global)}` : "";
	const globalText = globalValue
		? `Global Defaults: ${nameOf(globalValue)}${globalEffort}`
		: "Global Defaults: Kilo's default";

	return (
		<div
			role="group"
			aria-label={label}
			className="border-border flex items-center gap-4 border-b p-3 last:border-b-0"
		>
			<div className="flex min-w-0 flex-1 flex-col gap-1">
				<span className="text-sm font-medium">{label}</span>
				<span className="text-muted-foreground flex min-w-0 items-center gap-1.5 text-xs">
					{origin === "inherited" ? (
						<>
							<OriginLabel origin="inherited">{globalText}</OriginLabel>
							<GlobalDefaultsLink page="models" label={`Open ${label} in Global Defaults`} />
						</>
					) : (
						<>
							<OriginLabel origin={origin} />
							<span className="truncate">
								· {globalValue ? globalText : "none in Global Defaults"}
							</span>
							<GlobalDefaultsLink page="models" label={`Open ${label} in Global Defaults`} />
						</>
					)}
				</span>
			</div>
			<div className="w-60 shrink-0">
				{Picker ? (
					<Picker
						aria-label={label}
						value={workspaceValue ?? globalValue}
						onChange={(model) => {
							setUnlocked(false);
							onChange(model);
						}}
						disabled={!editable}
						{...(effort
							? {
									effort: effort.workspace ?? effort.global,
									onEffortChange: (next: string) => {
										setUnlocked(false);
										effort.onChange(next);
									},
								}
							: {})}
					/>
				) : (
					<StaticField text={nameOf(workspaceValue ?? globalValue) ?? "Kilo's default"} />
				)}
			</div>
			<div className="flex w-24 shrink-0 justify-end">
				{overridden ? (
					<Button type="button" variant="ghost" size="sm" onClick={onReset}>
						<RotateCcwIcon data-icon="inline-start" aria-hidden />
						Reset
					</Button>
				) : !inheritsValue ? null : unlocked ? (
					<Button type="button" variant="ghost" size="sm" onClick={() => setUnlocked(false)}>
						Cancel
					</Button>
				) : (
					<Button
						type="button"
						variant="outline"
						size="sm"
						disabled={!Picker}
						aria-label={`Override ${label}`}
						onClick={() => setUnlocked(true)}
					>
						Override
					</Button>
				)}
			</div>
		</div>
	);
}

function StaticField({ text }: { text: string }) {
	return (
		<div className="bg-muted/50 text-muted-foreground flex h-8 items-center gap-1.5 rounded-lg border pr-2 pl-2.5 text-sm">
			<span className="min-w-0 flex-1 truncate">{text}</span>
			<ChevronDownIcon className="size-3.5 shrink-0" aria-hidden />
		</div>
	);
}

function UpcomingRow({ label }: { label: string }) {
	return (
		<div className="border-border flex items-center gap-4 border-b p-3 last:border-b-0">
			<div className="flex min-w-0 flex-1 flex-col gap-1">
				<span className="text-sm font-medium">{label}</span>
				<span className="text-muted-foreground text-xs">Set per agent for now, under Agents</span>
			</div>
			<div className="w-60 shrink-0">
				<StaticField text="Coming soon" />
			</div>
			<div className="w-24 shrink-0" />
		</div>
	);
}
