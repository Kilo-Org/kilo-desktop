import { PlusIcon, RotateCcwIcon, XIcon } from "lucide-react";
import { useState, type FormEvent, type ReactNode } from "react";

import { useDomainObject, useDomainObjectState } from "@kilo-desktop/kernel/web";
import { Models, type ModelsState } from "@kilo-desktop/plugin-core/contracts";
import { Navigation } from "@kilo-desktop/plugin-shell/contracts";
import { Badge } from "@kilo-desktop/ui/components/badge";
import { Button } from "@kilo-desktop/ui/components/button";
import { FieldError } from "@kilo-desktop/ui/components/field";
import { Input } from "@kilo-desktop/ui/components/input";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@kilo-desktop/ui/components/select";
import { SettingsSection } from "@kilo-desktop/ui/components/settings-page-header";
import { SummaryCard } from "@kilo-desktop/ui/components/summary-card";

import type { PermissionRuleEntry } from "../../contracts";
import { useModelPicker, type SettingsScope } from "../workspaces/settings/settings-scope";
import { MemoryDefaultsRows } from "../workspaces/settings/MemoryDefaultsRows";
import { useInstructionFiles } from "../workspaces/settings/useInstructionFiles";
import { useWorkspaceModels } from "../workspaces/settings/useWorkspaceModels";
import { useWorkspacePermissions } from "../workspaces/settings/useWorkspacePermissions";
import { OverridesBadge } from "./OverridesBadge";
import { useGlobalOverrides } from "./useGlobalDefaults";

const GLOBAL: SettingsScope = { kind: "global" };
const selectModelNames = (state: ModelsState) => state.models;

/** A row in a Global Defaults card: label and note, its control, and who overrides it. */
function DefaultRow({
	title,
	description,
	control,
	badge,
}: {
	title: string;
	description?: string | undefined;
	control?: ReactNode;
	badge?: ReactNode;
}) {
	return (
		<SummaryCard.Row>
			<SummaryCard.Content>
				<SummaryCard.Title>{title}</SummaryCard.Title>
				{description ? <SummaryCard.Description>{description}</SummaryCard.Description> : null}
			</SummaryCard.Content>
			<SummaryCard.Actions className="gap-3">
				{control}
				{badge ? <span className="flex w-32 justify-end">{badge}</span> : null}
			</SummaryCard.Actions>
		</SummaryCard.Row>
	);
}

export function GlobalModels() {
	const { models, error, save } = useWorkspaceModels(GLOBAL);
	const overrides = useGlobalOverrides();
	const renderPicker = useModelPicker();
	const names = useDomainObjectState(Models, selectModelNames);
	const nameOf = (id: string) => names?.[id]?.name ?? id;
	const change = async (changes: Parameters<typeof save>[0]) => {
		await save(changes);
		void overrides.refresh();
	};
	const open = overrides.openWorkspace
		? (workspaceId: string) => void overrides.openWorkspace?.(workspaceId, "models")
		: undefined;
	if (!models) return null;
	const picker = (
		label: string,
		value: string | null,
		onChange: (model: string) => void,
		effort?: { value: string | null; onChange: (effort: string) => void },
	) =>
		renderPicker ? (
			<div className="w-56">
				{renderPicker({
					"aria-label": label,
					value,
					onChange,
					...(effort ? { effort: effort.value, onEffortChange: effort.onChange } : {}),
				})}
			</div>
		) : (
			<span className="text-sm">{value ? nameOf(value) : "Kilo's default"}</span>
		);
	const reset = (label: string, onReset: () => void) => (
		<Button
			type="button"
			variant="ghost"
			size="icon-sm"
			aria-label={`Use Kilo's default ${label.toLowerCase()}`}
			title="Use Kilo's default"
			onClick={onReset}
		>
			<RotateCcwIcon />
		</Button>
	);
	return (
		<div className="flex min-w-0 flex-col gap-6" data-qa-id="global-models">
			<SettingsSection title="Models">
				<SummaryCard.Group>
					<DefaultRow
						title="Default model"
						description={
							models.workspace.model
								? `Used when a session starts · effort is the ${models.defaultAgent} agent's`
								: "Not set, so Kilo picks one"
						}
						control={
							<>
								{models.workspace.model
									? reset("Default model", () => void change({ model: null, effort: null }))
									: null}
								{picker(
									"Default model",
									models.workspace.model,
									(model) => void change({ model }),
									{
										value: models.workspace.effort,
										onChange: (effort) => void change({ effort }),
									},
								)}
							</>
						}
						badge={
							<OverridesBadge
								overrides={overrides.of("model", "effort")}
								pageTitle="Models"
								nameOf={nameOf}
								onOpen={open}
							/>
						}
					/>
					<DefaultRow
						title="Small model"
						description="Titles, summaries and quick checks"
						control={
							<>
								{models.workspace.smallModel
									? reset("Small model", () => void change({ smallModel: null }))
									: null}
								{picker(
									"Small model",
									models.workspace.smallModel,
									(smallModel) => void change({ smallModel }),
								)}
							</>
						}
						badge={
							<OverridesBadge
								overrides={overrides.of("smallModel")}
								pageTitle="Models"
								nameOf={nameOf}
								onOpen={open}
							/>
						}
					/>
					<DefaultRow
						title="Subagent model"
						description="Coming soon. Set per agent for now, under Agents"
					/>
				</SummaryCard.Group>
			</SettingsSection>
			{error ? <FieldError>{error}</FieldError> : null}
		</div>
	);
}

export function GlobalInstructions() {
	const instructions = useInstructionFiles(GLOBAL);
	const overrides = useGlobalOverrides();
	const names = useDomainObjectState(Models, selectModelNames);
	const nameOf = (id: string) => names?.[id]?.name ?? id;
	const open = overrides.openWorkspace
		? (workspaceId: string) => void overrides.openWorkspace?.(workspaceId, "memory")
		: undefined;
	const add = async () => {
		await instructions.addFiles();
		void overrides.refresh();
	};
	return (
		<div className="flex min-w-0 flex-col gap-6" data-qa-id="global-instructions">
			<SettingsSection title="Instructions">
				<p className="text-muted-foreground -mt-1 px-4 text-xs">
					Memory notes belong to each workspace; turn memory on in a workspace's settings.
				</p>
				<SummaryCard.Group>
					<MemoryDefaultsRows
						scope={GLOBAL}
						badge={(setting) => (
							<OverridesBadge
								overrides={overrides.of(setting)}
								pageTitle="Memory & Instructions"
								nameOf={nameOf}
								onOpen={open}
							/>
						)}
					/>
				</SummaryCard.Group>
			</SettingsSection>
			<SettingsSection
				title="Instruction files"
				actions={
					<span className="flex items-center gap-3">
						<OverridesBadge
							overrides={overrides.of("instructions")}
							verb="Extended"
							pageTitle="Memory & Instructions"
							onOpen={open}
						/>
						{instructions.canAdd ? (
							<Button type="button" variant="outline" size="sm" onClick={() => void add()}>
								<PlusIcon data-icon="inline-start" aria-hidden />
								Add file
							</Button>
						) : null}
					</span>
				}
			>
				<p className="text-muted-foreground -mt-1 px-4 text-xs">
					Every workspace reads these, after its own files.
				</p>
				<SummaryCard.Group>
					{instructions.files === null ? null : instructions.files.length === 0 ? (
						<p className="text-muted-foreground px-4 py-3 text-sm">
							No global instruction files yet. Add an AGENTS.md to your Kilo settings folder, or add
							a file here.
						</p>
					) : (
						instructions.files.map((file) => (
							<SummaryCard.Row key={file.entry} data-qa-id="global-instruction-file">
								<SummaryCard.Content>
									<SummaryCard.Title
										className="truncate font-mono text-xs"
										title={file.path ?? file.entry}
									>
										{file.entry}
									</SummaryCard.Title>
									<SummaryCard.Description>
										{file.source === "discovered"
											? "Found by name. Delete or rename the file to stop agents reading it."
											: "Listed in your global kilo.json"}
									</SummaryCard.Description>
								</SummaryCard.Content>
								<SummaryCard.Actions>
									{file.exists === false ? <Badge variant="destructive">Missing</Badge> : null}
									{file.source === "config" ? (
										<Button
											type="button"
											variant="ghost"
											size="icon-sm"
											aria-label={`Remove ${file.entry}`}
											onClick={() => {
												instructions.removeFile(file.entry);
												void overrides.refresh();
											}}
										>
											<XIcon />
										</Button>
									) : null}
								</SummaryCard.Actions>
							</SummaryCard.Row>
						))
					)}
				</SummaryCard.Group>
			</SettingsSection>
			{instructions.error ? <FieldError>{instructions.error}</FieldError> : null}
		</div>
	);
}

const ACTIONS: Record<PermissionRuleEntry["action"], string> = {
	allow: "Allow",
	ask: "Ask",
	deny: "Deny",
};

export function GlobalPermissions() {
	const permissions = useWorkspacePermissions(GLOBAL);
	const overrides = useGlobalOverrides();
	const [adding, setAdding] = useState(false);
	const open = overrides.openWorkspace
		? (workspaceId: string) => void overrides.openWorkspace?.(workspaceId, "permissions")
		: undefined;
	const rules = permissions.rules?.workspace ?? [];
	return (
		<div className="flex min-w-0 flex-col gap-6" data-qa-id="global-permissions">
			<SettingsSection
				title="Auto-approve rules"
				actions={
					<span className="flex items-center gap-3">
						<OverridesBadge
							overrides={overrides.of("permissions")}
							verb="Extended"
							pageTitle="Permissions"
							onOpen={open}
						/>
						<Button
							type="button"
							variant="outline"
							size="sm"
							disabled={adding}
							onClick={() => setAdding(true)}
						>
							<PlusIcon data-icon="inline-start" aria-hidden />
							Add rule
						</Button>
					</span>
				}
			>
				<p className="text-muted-foreground -mt-1 px-4 text-xs">
					Checked after a workspace's own rules.
				</p>
				<SummaryCard.Group>
					{adding ? (
						<AddRule
							onCancel={() => setAdding(false)}
							onAdd={async (rule) => {
								if (await permissions.addRule(rule)) {
									setAdding(false);
									void overrides.refresh();
								}
							}}
						/>
					) : null}
					{permissions.rules && rules.length === 0 && !adding ? (
						<p className="text-muted-foreground px-4 py-3 text-sm">
							No rules yet. Agents ask before running commands or editing files.
						</p>
					) : null}
					{rules.map((rule) => (
						<SummaryCard.Row
							key={`${rule.tool}:${rule.pattern}`}
							data-qa-id="global-permission-rule"
						>
							<SummaryCard.Content>
								<SummaryCard.Title className="truncate font-mono text-xs">
									{rule.tool} <span className="text-muted-foreground">{rule.pattern}</span>
								</SummaryCard.Title>
							</SummaryCard.Content>
							<SummaryCard.Actions>
								<span className="text-sm">{ACTIONS[rule.action]}</span>
								<Button
									type="button"
									variant="ghost"
									size="icon-sm"
									aria-label={`Remove ${rule.tool} ${rule.pattern}`}
									onClick={() => {
										permissions.removeRule(rule.tool, rule.pattern);
										void overrides.refresh();
									}}
								>
									<XIcon />
								</Button>
							</SummaryCard.Actions>
						</SummaryCard.Row>
					))}
				</SummaryCard.Group>
			</SettingsSection>
			{permissions.error ? <FieldError>{permissions.error}</FieldError> : null}
		</div>
	);
}

function AddRule({
	onAdd,
	onCancel,
}: {
	onAdd(rule: PermissionRuleEntry): void;
	onCancel(): void;
}) {
	const [tool, setTool] = useState("bash");
	const [pattern, setPattern] = useState("");
	const [action, setAction] = useState<PermissionRuleEntry["action"]>("allow");
	const valid = tool.trim() !== "" && pattern.trim() !== "";
	const submit = (event: FormEvent) => {
		event.preventDefault();
		if (valid) onAdd({ tool: tool.trim(), pattern: pattern.trim(), action });
	};
	const items = (Object.keys(ACTIONS) as PermissionRuleEntry["action"][]).map((value) => ({
		value,
		label: ACTIONS[value],
	}));
	return (
		<form aria-label="New rule" onSubmit={submit} className="flex items-center gap-2 px-4 py-3">
			<Input
				aria-label="Tool"
				value={tool}
				onChange={(event) => setTool(event.target.value)}
				className="h-8 w-28 font-mono text-xs"
			/>
			<Input
				aria-label="Pattern"
				placeholder="git status*"
				autoFocus
				value={pattern}
				onChange={(event) => setPattern(event.target.value)}
				className="h-8 min-w-0 flex-1 font-mono text-xs"
			/>
			<Select
				value={action}
				items={items}
				onValueChange={(next) => next && setAction(next as PermissionRuleEntry["action"])}
			>
				<SelectTrigger aria-label="Action" className="h-8 w-24">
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
			<Button type="button" variant="ghost" size="sm" onClick={onCancel}>
				Cancel
			</Button>
			<Button type="submit" size="sm" disabled={!valid}>
				Add
			</Button>
		</form>
	);
}

/** Global Defaults pages whose settings live elsewhere in Settings, linked there. */
export function GlobalElsewhere({
	title,
	description,
	section,
	linkLabel,
}: {
	title: string;
	description: string;
	section: string;
	linkLabel: string;
}) {
	const navigation = useDomainObject(Navigation);
	return (
		<SettingsSection title={title}>
			<SummaryCard.Group>
				<DefaultRow
					title={title}
					description={description}
					control={
						navigation ? (
							<Button
								type="button"
								variant="outline"
								size="sm"
								onClick={() => void navigation.methods.openSettings({ section })}
							>
								{linkLabel}
							</Button>
						) : null
					}
				/>
			</SummaryCard.Group>
		</SettingsSection>
	);
}
